import type { SleepStep, WakeStep } from "@notlost/contracts";
import {
  clearDiskProblem,
  clearPoolProblem,
  fillPoolMember,
  recordPoolName,
  recordPoolSpace,
  recordWake,
  setPoolProblem,
  type PoolRow,
} from "@notlost/core";
import { poolAuditSubject } from "../audit/pool-subject.ts";
import type { DevicesCore } from "./devices-core.ts";
import { isPoolImported } from "./disk-state.ts";
import { isPoolProblem, toDiskError } from "./errors.ts";
import type { HealthReads } from "./health-reads.ts";
import { disksOfPool, poolsOfDisk, requirePool } from "./links.ts";
import { lockKeys } from "./operation-queue.ts";
import type { ImportedPool } from "./presence.ts";
import { performExport } from "./sleep.ts";
import { DiskError, type AwakePool } from "./types.ts";
import { performPoolWake } from "./wake.ts";

const LOCKED_MESSAGE = "An encrypted dataset is locked. NotLost cannot unlock it yet, so that data stays out of reach.";

/** The wake steps that act on the Pool rather than on its Disks: a `failed` there is the Pool's problem. */
const poolSteps: ReadonlySet<WakeStep> = new Set<WakeStep>(["waiting-for-pool", "importing", "mounting"]);

export interface PoolSideHooks {
  /** Puts the Disk to sleep now; the caller holds its queue and those of its Pools. */
  readonly sleepDiskNow: (diskId: string) => Promise<void>;
}

/** The Pool side of the devices service (devices 0007): wake, import, mount, export and sleep of a Pool. */
export class PoolSide {
  readonly #core: DevicesCore;
  readonly #health: HealthReads;
  readonly #hooks: PoolSideHooks;
  readonly #wakes = new Map<string, Promise<AwakePool>>();

  constructor(core: DevicesCore, health: HealthReads, hooks: PoolSideHooks) {
    this.#core = core;
    this.#health = health;
    this.#hooks = hooks;
  }

  diskIds(poolId: string): string[] {
    return disksOfPool(this.#core.db, poolId).map((disk) => disk.id);
  }

  isWaking(poolId: string): boolean {
    requirePool(this.#core.db, poolId);
    return this.diskIds(poolId).some((diskId) => this.#core.progress.get(diskId)?.kind === "waking");
  }

  async ensureAwake(poolId: string, signal: AbortSignal | undefined): Promise<AwakePool> {
    const core = this.#core;
    const pool = requirePool(core.db, poolId);
    // A Pool of a layout NotLost doesn't support is never used, even when imported outside NotLost: the wake says so.
    const usable =
      pool.problemCode !== "unsupported-layout" &&
      isPoolImported(pool, core.presence.snapshot) &&
      core.presence.helperAvailable &&
      this.diskIds(poolId).every((diskId) => !core.progress.has(diskId));
    const awake = usable ? awakeOf(pool) : await untilAborted(this.#startWake(poolId, false), signal);
    core.leases.touchHand(poolId);
    return awake;
  }

  requireAwake(poolId: string): AwakePool {
    const core = this.#core;
    const pool = requirePool(core.db, poolId);
    const states = disksOfPool(core.db, poolId).map((disk) => core.disk(disk).state);
    if (states.some((state) => state.power === "not-found")) throw new DiskError("not-found", "The disk is not plugged in.");
    if (!isPoolImported(pool, core.presence.snapshot) || states.some((state) => state.power !== "awake")) {
      throw new DiskError("asleep", "The pool is asleep.");
    }
    return awakeOf(pool);
  }

  async wakeByHand(poolId: string): Promise<void> {
    requirePool(this.#core.db, poolId);
    this.#core.leases.holdByHand(poolId, this.#core.timings.leaseMs);
    // A failed wake is on the state.
    await this.#startWake(poolId, false).catch(() => undefined);
  }

  checkManualSleep(poolId: string, endBrowsing: boolean): void {
    const { leases } = this.#core;
    if (leases.has(poolId, "run")) throw new DiskError("run-active", "A run is using this pool.");
    if (!endBrowsing && leases.has(poolId, "browse")) throw new DiskError("browse-open", "Someone is browsing this pool.");
  }

  /** Exports the Pool, then sleeps each of its Disks that no other leased Pool holds (devices 0007). */
  async sleepByHand(poolId: string, endBrowsing: boolean): Promise<void> {
    const core = this.#core;
    const pool = requirePool(core.db, poolId);
    this.checkManualSleep(poolId, endBrowsing);
    core.leases.endKinds(poolId, ["browse", "hand", "restart"], "sleep", { quiet: true });
    const disks = disksOfPool(core.db, poolId);
    const diskIds = disks.map((disk) => disk.id);
    const poolIds = [poolId, ...diskIds.flatMap((diskId) => poolsOfDisk(core.db, diskId).map((other) => other.id))];
    await core.queue.runHolding(lockKeys(poolIds, diskIds), async () => {
      // A run or a browse may have come in while this sleep waited its turn. A wake by hand since then is queued
      // behind this sleep and keeps its lease.
      this.checkManualSleep(poolId, endBrowsing);
      core.leases.endKinds(poolId, ["browse"], "sleep", { quiet: true });
      // The Disks show going to sleep from the export to their own sleep, which ends their progress.
      const step = (sleepStep: SleepStep): void => {
        core.setProgress(diskIds, { kind: "going-to-sleep", step: sleepStep });
      };
      try {
        await this.exportNow(pool, diskIds, step);
      } catch {
        // On the Pool's state; its Disks stay awake.
        await core.finish(diskIds);
        return;
      }
      const kept: string[] = [];
      for (const diskId of diskIds) {
        const held = poolsOfDisk(core.db, diskId).some((other) => other.id !== poolId && core.leases.count(other.id) > 0);
        if (held) kept.push(diskId);
        else await this.#hooks.sleepDiskNow(diskId);
      }
      if (kept.length > 0) await core.finish(kept);
    });
  }

  /**
   * Exports the Pool if it is imported, showing the steps on `diskIds`; the caller holds the queues. A failure is saved
   * on the Pool and thrown.
   */
  async exportNow(pool: PoolRow, diskIds: readonly string[], step?: (step: SleepStep) => void): Promise<void> {
    const core = this.#core;
    const show =
      step ??
      ((sleepStep: SleepStep): void => {
        core.setProgress(diskIds, { kind: "going-to-sleep", step: sleepStep });
      });
    try {
      // Exported or already not imported, the Pool is out of use: what kept it from being used is over.
      await performExport({ ...core.env, step: show }, pool.guid);
      clearPoolProblem(core.db, pool.id);
    } catch (error) {
      const failure = toDiskError(error);
      // Devices 0006: a `failed` is kept on the record the operation acted on, and an export acts on the Pool.
      core.recordFailure(failure, { poolId: pool.id, diskIds, onPool: isPoolProblem(failure.code) || failure.code === "failed" });
      throw failure;
    } finally {
      if (step === undefined) await core.finish(diskIds);
    }
  }

  async importAnyway(poolId: string, confirmed: boolean): Promise<void> {
    const core = this.#core;
    const pool = requirePool(core.db, poolId);
    if (!confirmed || pool.problemCode !== "pool-in-use-elsewhere") {
      throw new DiskError("not-applicable", "Import anyway only applies to a pool that is in use elsewhere.");
    }
    core.leases.holdByHand(poolId, core.timings.leaseMs);
    const subject = `pool ${pool.name} (GUID ${pool.guid})`;
    const audited = poolAuditSubject(core.db, pool);
    try {
      await this.#startWake(poolId, true);
      core.audit.record({ action: "pool-import-anyway", ...audited, result: "succeeded", detail: `Imported ${subject} with force.` });
    } catch (error) {
      const detail = `Importing ${subject} with force failed: ${toDiskError(error).message}`;
      core.audit.record({ action: "pool-import-anyway", ...audited, result: "failed", detail });
    }
  }

  /** What a good pass tells about a Pool that is worth saving: its space, and its Disks' health while it is imported. */
  learnFrom(pool: PoolRow, listing: ImportedPool): void {
    const core = this.#core;
    const now = core.clock();
    const stale = pool.spaceAt === null || now.getTime() - Date.parse(pool.spaceAt) >= core.timings.spaceRefreshMs;
    const changed = pool.sizeBytes !== listing.sizeBytes || pool.allocatedBytes !== listing.allocatedBytes;
    if (stale || changed) {
      recordPoolSpace(core.db, pool.id, { sizeBytes: listing.sizeBytes, allocatedBytes: listing.allocatedBytes, at: now.toISOString() });
    }
    for (const diskId of this.diskIds(pool.id)) this.#health.refresh(diskId);
  }

  /** A Pool found imported after a restart is held for a while: nobody is known to hold it (devices 0004, 0007). */
  holdAfterRestart(pools: readonly PoolRow[]): void {
    const core = this.#core;
    for (const pool of pools) {
      if (isPoolImported(pool, core.presence.snapshot)) {
        core.leases.acquire(pool.id, { kind: "restart", holderId: "restart", timeToLiveMs: core.timings.leaseMs });
      }
    }
  }

  #startWake(poolId: string, force: boolean): Promise<AwakePool> {
    const running = this.#wakes.get(poolId);
    if (running !== undefined && !force) return running;
    const pool = requirePool(this.#core.db, poolId);
    const diskIds = this.diskIds(poolId);
    const wake = this.#core.queue.runHolding(lockKeys([poolId], diskIds), () => this.#wakeNow(pool.id, force));
    if (running === undefined) {
      this.#wakes.set(poolId, wake);
      const forget = (): void => {
        if (this.#wakes.get(poolId) === wake) this.#wakes.delete(poolId);
      };
      wake.then(forget, forget);
    }
    return wake;
  }

  async #wakeNow(poolId: string, force: boolean): Promise<AwakePool> {
    const core = this.#core;
    const { db } = core;
    const pool = requirePool(db, poolId);
    const disks = disksOfPool(db, poolId);
    const diskIds = disks.map((disk) => disk.id);
    const startedAt = core.now();
    let lastStep: WakeStep = "finding";
    const step = (wakeStep: WakeStep): void => {
      lastStep = wakeStep;
      // The Pool is being brought up from sleep: runs that ended before it do not count any more.
      if (wakeStep !== "finding" && wakeStep !== "mounting") core.leases.startCycle(poolId);
      core.setProgress(diskIds, { kind: "waking", step: wakeStep, startedAt, limitMs: core.timings.wakeLimitMs });
    };
    const fillMember: Parameters<typeof performPoolWake>[0]["fillMember"] = (diskId, member) => {
      const { vdevGuid, partitionUuid, wholeDisk } = member;
      fillPoolMember(db, poolId, diskId, { vdevGuid, partitionUuid, wholeDisk });
    };
    try {
      const result = await performPoolWake({ ...core.env, step, fillMember }, { pool, disks }, { force });
      const at = core.now();
      for (const { diskId, busId } of result.ports) {
        recordWake(db, diskId, { at, usbPort: busId });
        clearDiskProblem(db, diskId);
      }
      recordPoolName(db, poolId, result.poolName, at);
      recordPoolSpace(db, poolId, { sizeBytes: result.listing.sizeBytes, allocatedBytes: result.listing.allocatedBytes, at });
      if (result.locked) setPoolProblem(db, poolId, { code: "locked", message: LOCKED_MESSAGE, at });
      else clearPoolProblem(db, poolId);
      // Queued behind this wake: the wake reports awake first and never waits on the read.
      for (const diskId of diskIds) this.#health.read(diskId);
      return { poolId, poolName: result.poolName, poolGuid: result.poolGuid, locked: result.locked };
    } catch (error) {
      const failure = toDiskError(error);
      const onPool = isPoolProblem(failure.code) || (failure.code === "failed" && poolSteps.has(lastStep));
      core.recordFailure(failure, { poolId, diskIds, onPool });
      throw failure;
    } finally {
      await core.finish(diskIds);
    }
  }
}

function awakeOf(pool: PoolRow): AwakePool {
  return { poolId: pool.id, poolName: pool.name, poolGuid: pool.guid, locked: pool.problemCode === "locked" };
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  return new Promise<T>((resolve, reject) => {
    const cancel = (): void => {
      reject(new DiskError("cancelled", "The wait was cancelled."));
    };
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", cancel);
    });
  });
}
