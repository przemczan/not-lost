import type { ConfirmationArgument, DestroyPoolResponse, PoolDestroyBlock, PoolDestroyView, SleepStep, WakeStep } from "@notlost/contracts";
import {
  addPoolMember,
  clearDiskProblem,
  clearMembersMissing,
  clearPoolProblem,
  fillPoolMember,
  getPool,
  getSyncRun,
  listDisks,
  listPoolMembers,
  listSyncJobs,
  markMemberMissing,
  recordPoolName,
  recordPoolSpace,
  recordWake,
  removePool,
  setPoolLayout,
  setPoolProblem,
  type PoolRow,
} from "@notlost/core";
import { poolAuditSubject } from "../audit/pool-subject.ts";
import type { DevicesCore } from "./devices-core.ts";
import { findInSnapshot, isPoolImported, isPoolReadOnly } from "./disk-state.ts";
import { commandRan, isBlockingPoolProblem, isPoolProblem, toDiskError } from "./errors.ts";
import type { HealthReads } from "./health-reads.ts";
import { disksOfPool, poolsOfDisk, requirePool } from "./links.ts";
import { degradedMessageOf, memberLabel, NOT_STALE_ALONE_MESSAGE, staleSideAlone } from "./mirror-problems.ts";
import { lockKeys, poolKey } from "./operation-queue.ts";
import { PoolDestroyAudit, toPoolDestroyError } from "./pool-destroy.ts";
import { checkPoolUse } from "./pool-use.ts";
import type { PoolStatusReads } from "./pool-status.ts";
import type { ImportedPool } from "./presence.ts";
import { performExport } from "./sleep.ts";
import { DiskError, PoolDestroyError, type AwakePool, type DatasetChangeOptions, type ManualSleepOptions } from "./types.ts";
import { performPoolWake, type PoolWakeEnv, type WakeMode } from "./wake.ts";

const LOCKED_MESSAGE = "An encrypted dataset is locked. NotLost cannot unlock it yet, so that data stays out of reach.";

/** Why a destroy is refused (devices 0011), as the card says it. */
const destroyRefusals: { readonly [Block in PoolDestroyBlock]: (jobCount: number) => string } = {
  asleep: () => "Wake the pool to destroy it.",
  "read-only": () => "The pool is open read-only. Close it first.",
  "has-jobs": (jobCount) => `Delete or move its ${String(jobCount)} sync ${jobCount === 1 ? "job" : "jobs"} first.`,
  "run-active": () => "A sync run is queued or running on this pool.",
};

/** The wake steps that act on the Pool rather than on its Disks: a `failed` there is the Pool's problem. */
const poolSteps: ReadonlySet<WakeStep> = new Set<WakeStep>(["waiting-for-pool", "importing", "mounting"]);

export interface PoolSideHooks {
  /** Puts the Disk to sleep now; the caller holds its queue and those of its Pools. */
  readonly sleepDiskNow: (diskId: string) => Promise<void>;
  /** The Pool was exported by hand: each of its Disks sleeps if its setting says so and no other leased Pool holds it. */
  readonly sleepIdleDisksAfterExport: (poolId: string) => void;
  /** A Pool on them was destroyed: each of these Disks sleeps if its setting says so and no other leased Pool holds it. */
  readonly sleepIdleDisks: (diskIds: readonly string[]) => void;
}

/** The Pool side of the devices service (devices 0007): wake, import, mount, scrub, export and sleep of a Pool. */
export class PoolSide {
  readonly #core: DevicesCore;
  readonly #health: HealthReads;
  readonly #status: PoolStatusReads;
  readonly #hooks: PoolSideHooks;
  readonly #wakes = new Map<string, Promise<AwakePool>>();

  constructor(core: DevicesCore, reads: { readonly health: HealthReads; readonly status: PoolStatusReads }, hooks: PoolSideHooks) {
    this.#core = core;
    this.#health = reads.health;
    this.#status = reads.status;
    this.#hooks = hooks;
    this.#status.onScanEnded((poolId, scan) => {
      if (scan.kind === "resilver" && scan.state === "finished") this.#settleResilver(poolId);
    });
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
    const pool = this.requireWritable(poolId);
    // A Pool of a layout or members NotLost doesn't know is never used, even when imported outside NotLost: the wake
    // checks it again and says so.
    const usable =
      !isBlockingPoolProblem(pool.problemCode) &&
      isPoolImported(pool, core.presence.snapshot) &&
      core.presence.helperAvailable &&
      this.diskIds(poolId).every((diskId) => !core.progress.has(diskId));
    const awake = usable ? awakeOf(pool) : await untilAborted(this.#startWake(poolId, "normal"), signal);
    core.leases.touchHand(poolId);
    return awake;
  }

  requireAwake(poolId: string): AwakePool {
    const core = this.#core;
    const pool = requirePool(core.db, poolId);
    const states = disksOfPool(core.db, poolId).map((disk) => core.disk(disk).state);
    // A Mirror imported without one side, degraded or open read-only, is used from the side found (devices 0007, 0012).
    const found = states.filter((state) => state.power !== "not-found");
    if (found.length === 0 || (pool.layout !== "mirror" && found.length < states.length)) {
      throw new DiskError("not-found", "The disk is not plugged in.");
    }
    if (!isPoolImported(pool, core.presence.snapshot) || found.some((state) => state.power !== "awake")) {
      throw new DiskError("asleep", "The pool is asleep.");
    }
    return awakeOf(pool);
  }

  /** Refuses with `read-only` while the Pool is open read-only (devices 0012): nothing may write to it. */
  requireWritable(poolId: string): PoolRow {
    const pool = requirePool(this.#core.db, poolId);
    if (this.isReadOnly(pool)) throw new DiskError("read-only", `Pool ${pool.name} is open read-only.`);
    return pool;
  }

  /** Imported read-only, as the last presence pass saw it (devices 0012). */
  isReadOnly(pool: PoolRow): boolean {
    return isPoolReadOnly(pool, this.#core.presence.snapshot);
  }

  async wakeByHand(poolId: string): Promise<void> {
    this.requireWritable(poolId);
    this.#core.leases.holdByHand(poolId, this.#core.timings.leaseMs);
    // A failed wake is on the state.
    await this.#startWake(poolId, "normal").catch(() => undefined);
  }

  /**
   * What the Destroy pool card shows (devices 0011): the first refusal in the order a destroy checks them, the Pool's
   * sync jobs, and its Disks that hold no other Pool, which NotLost forgets with it.
   */
  destroyView(pool: PoolRow): PoolDestroyView {
    const core = this.#core;
    const jobCount = listSyncJobs(core.db, { poolId: pool.id }).length;
    const blocked: PoolDestroyBlock | null = !isPoolImported(pool, core.presence.snapshot)
      ? "asleep"
      : this.isReadOnly(pool)
        ? "read-only"
        : jobCount > 0
          ? "has-jobs"
          : core.leases.holders(pool.id, "run").length > 0
            ? "run-active"
            : null;
    const disksForgotten = disksOfPool(core.db, pool.id)
      .filter((disk) => poolsOfDisk(core.db, disk.id).every((other) => other.id === pool.id))
      .map((disk) => ({ id: disk.id, label: disk.label }));
    return { blocked, jobCount, disksForgotten };
  }

  /**
   * Destroys an added Pool by hand (devices 0011), on its queue and its Disks': refused while it isn't imported, holds
   * sync jobs or has a run, before any host command. Its browse sessions and leases end first. The rows go only once the
   * helper destroyed the pool; each Disk left with no Pool is forgotten, and each other one sleeps as its setting says.
   */
  async destroyByHand(poolId: string, confirmation: ConfirmationArgument): Promise<DestroyPoolResponse> {
    const core = this.#core;
    this.#checkDestroy(requirePool(core.db, poolId));
    const diskIds = this.diskIds(poolId);
    return await core.queue.runHolding(lockKeys([poolId], diskIds), async () => {
      // A sleep or a run may have come first.
      const pool = requirePool(core.db, poolId);
      const view = this.#checkDestroy(pool);
      // Quiet, so the Pool's Disks aren't put to sleep as its last lease ends.
      core.leases.endKinds(poolId, ["browse", "hand", "restart", "upkeep"], "sleep", { quiet: true });
      const audit = new PoolDestroyAudit(core, pool, view.disksForgotten, confirmation);
      let answer;
      try {
        answer = await core.env.mutate(() => core.env.helper.call("pool.destroy", { pool: pool.name, confirmation }));
      } catch (error) {
        if (!commandRan(error)) throw toPoolDestroyError(error);
        this.#destroyFailed(pool, audit, error.message);
      }
      if (!answer.ok) this.#destroyFailed(pool, audit, answer.message ?? `Pool ${pool.name} could not be destroyed.`);
      const { removedDiskIds } = removePool(core.db, poolId);
      this.#status.forget(poolId, { quiet: true });
      for (const diskId of removedDiskIds) core.emitDiskRemoved(diskId);
      audit.record({ ok: true });
      const kept = diskIds.filter((diskId) => !removedDiskIds.includes(diskId));
      for (const diskId of kept) core.emitDisk(diskId);
      this.#hooks.sleepIdleDisks(kept);
      return { disksForgotten: view.disksForgotten };
    });
  }

  /** The destroy's first refusal, if any (devices 0011); else what it will do. */
  #checkDestroy(pool: PoolRow): PoolDestroyView {
    const view = this.destroyView(pool);
    if (view.blocked === null) return view;
    throw new PoolDestroyError(view.blocked, destroyRefusals[view.blocked](view.jobCount));
  }

  /** The host's command failed: every row stays, the Pool shows `failed` with the host's message. */
  #destroyFailed(pool: PoolRow, audit: PoolDestroyAudit, message: string): never {
    setPoolProblem(this.#core.db, pool.id, { code: "failed", message, at: this.#core.now() });
    audit.record({ ok: false, message });
    this.#core.emitPool(pool.id);
    throw new PoolDestroyError("destroy-failed", message);
  }

  /** The Pool was exported outside `exportNow`, as Remove disk does (devices 0013): its last status read is over. */
  forgetStatus(poolId: string): void {
    this.#status.forget(poolId, { quiet: true });
  }

  /** A manual sleep or export: refused while a run, a browse, a scrub or a resilver uses the Pool, unless told to end it. */
  checkManualSleep(poolId: string, options: ManualSleepOptions): void {
    // Every run counts, queued or running: a queued run would wake the Pool again.
    checkPoolUse(this.#core.leases, poolId, options.endBrowsing === true ? { endBrowsing: true } : {});
    const scan = this.#status.runningKind(poolId);
    if (scan === "scrub" && options.stopScrub !== true) throw new DiskError("scrub-running", "A scrub is checking this pool.");
    // A resilver is never stopped by hand: the Pool stays awake until its Disks are back in step (devices 0007).
    if (scan === "resilver") throw new DiskError("resilvering", "This pool is copying data back onto a returned disk.");
  }

  /**
   * A change to the Pool's datasets by hand (devices 0008), run on the Pool's queue: it needs the Pool imported, and
   * writable unless it only reads (devices 0012), and touches its hand lease. A change `refusedBy` runs is refused while
   * a run copies into the Pool, as a manual sleep is; by browsing too, while a browse session is open, unless
   * `endBrowsing` ends the session first. A queued run doesn't count, and is left alone.
   */
  async changeDatasets<T>(poolId: string, options: DatasetChangeOptions, work: (pool: AwakePool) => Promise<T>): Promise<T> {
    const core = this.#core;
    const check = (): AwakePool => {
      const awake = this.requireAwake(poolId);
      if (options.readsOnly !== true) this.requireWritable(poolId);
      if (options.refusedBy !== "nothing") {
        checkPoolUse(core.leases, poolId, {
          ...(options.endBrowsing === true ? { endBrowsing: true } : {}),
          ...(options.refusedBy === "runs" ? { runsOnly: true } : {}),
          runCounts: (runId) => getSyncRun(core.db, runId)?.status === "running",
        });
      }
      return awake;
    };
    check();
    return await core.queue.run(poolKey(poolId), async () => {
      // Something may have come first: a sleep, a run that started, a browse that opened.
      const awake = check();
      if (options.refusedBy === "runs-and-browsing" && options.endBrowsing === true && core.leases.has(poolId, "browse")) {
        // Held by hand first, so the Pool isn't put to sleep as its last lease ends.
        core.leases.holdByHand(poolId, core.timings.leaseMs);
        core.leases.endKinds(poolId, ["browse"], "sleep");
      }
      core.leases.touchHand(poolId);
      return await work(awake);
    });
  }

  /** Stops the Pool's scrub when one runs; the caller holds the Pool's queue. */
  async stopScrubNow(pool: PoolRow): Promise<void> {
    if (this.#status.runningKind(pool.id) !== "scrub") return;
    await this.#scrubCall(pool, "stop");
  }

  /** Starts or stops a scrub of an imported Pool, never during a resilver; no confirmation (devices 0007). */
  async scrub(poolId: string, action: "start" | "stop"): Promise<void> {
    const core = this.#core;
    const pool = requirePool(core.db, poolId);
    this.#checkScrub(pool);
    await core.queue.run(poolKey(poolId), async () => {
      // A sleep or an export may have come first.
      this.#checkScrub(pool);
      await this.#scrubCall(pool, action);
      // At once, so the Pool's Disks don't sleep before the read shows the scrub.
      if (action === "start") this.#status.holdUpkeep(poolId, "scrub");
    });
    await this.#status.read(poolId);
  }

  /**
   * Exports only this Pool by hand and leaves its Disks bound; each then sleeps only as its own setting says. Import is
   * the Pool's wake.
   */
  async exportByHand(poolId: string, options: ManualSleepOptions): Promise<void> {
    const core = this.#core;
    const pool = requirePool(core.db, poolId);
    this.#checkExport(pool, options);
    core.leases.endKinds(poolId, ["browse", "hand", "restart"], "sleep", { quiet: true });
    const diskIds = this.diskIds(poolId);
    await core.queue.runHolding(lockKeys([poolId], diskIds), async () => {
      this.#checkExport(pool, options);
      core.leases.endKinds(poolId, ["browse"], "sleep", { quiet: true });
      if (options.stopScrub === true) await this.stopScrubNow(pool);
      await this.exportNow(pool, diskIds);
    });
    this.#hooks.sleepIdleDisksAfterExport(poolId);
  }

  /** Exports the Pool, then sleeps each of its Disks that no other leased Pool holds (devices 0007). */
  async sleepByHand(poolId: string, options: ManualSleepOptions): Promise<void> {
    const core = this.#core;
    const pool = requirePool(core.db, poolId);
    this.checkManualSleep(poolId, options);
    core.leases.endKinds(poolId, ["browse", "hand", "restart"], "sleep", { quiet: true });
    const disks = disksOfPool(core.db, poolId);
    const diskIds = disks.map((disk) => disk.id);
    const poolIds = [poolId, ...diskIds.flatMap((diskId) => poolsOfDisk(core.db, diskId).map((other) => other.id))];
    await core.queue.runHolding(lockKeys(poolIds, diskIds), async () => {
      // A run or a browse may have come in while this sleep waited its turn. A wake by hand since then is queued
      // behind this sleep and keeps its lease.
      this.checkManualSleep(poolId, options);
      core.leases.endKinds(poolId, ["browse"], "sleep", { quiet: true });
      if (options.stopScrub === true) await this.stopScrubNow(pool);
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
      // Whether a Mirror has one copy, a side on no added Disk or a stale side alone outlasts the import (devices 0007,
      // 0012).
      const lasting = getPool(core.db, pool.id)?.problemCode;
      if (lasting !== "pool-degraded" && lasting !== "pool-incomplete" && lasting !== "stale-mirror-disk") {
        clearPoolProblem(core.db, pool.id);
      }
      // Its scrub or resilver stops with it; the caller sleeps the Disks or leaves them.
      this.#status.forget(pool.id, { quiet: true });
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
    const pool = this.requireWritable(poolId);
    if (!confirmed || pool.problemCode !== "pool-in-use-elsewhere") {
      throw new DiskError("not-applicable", "Import anyway only applies to a pool that is in use elsewhere.");
    }
    core.leases.holdByHand(poolId, core.timings.leaseMs);
    const subject = `pool ${pool.name} (GUID ${pool.guid})`;
    const audited = poolAuditSubject(core.db, pool);
    try {
      await this.#startWake(poolId, "force");
      core.audit.record({ action: "pool-import-anyway", ...audited, result: "succeeded", detail: `Imported ${subject} with force.` });
    } catch (error) {
      const detail = `Importing ${subject} with force failed: ${toDiskError(error).message}`;
      core.audit.record({ action: "pool-import-anyway", ...audited, result: "failed", detail });
    }
  }

  /**
   * Opens a Mirror's stale side alone read-only (devices 0012), never forced: refused before any host command unless the
   * Pool has `stale-mirror-disk`, isn't imported, and the Disk of its side that missed changes is the only one found, or
   * while a run holds it. It holds the `hand` lease, and the Pool keeps `stale-mirror-disk` and its `missing_since`.
   */
  async openReadOnly(poolId: string, confirmed: boolean): Promise<void> {
    const core = this.#core;
    const pool = requirePool(core.db, poolId);
    const members = listPoolMembers(core.db, poolId);
    const disks = disksOfPool(core.db, poolId);
    const found = (diskId: string): boolean => {
      const disk = disks.find((candidate) => candidate.id === diskId);
      return disk !== undefined && findInSnapshot(disk, core.presence.snapshot).kind !== "notFound";
    };
    const stale = pool.layout === "mirror" ? staleSideAlone(members, found) : undefined;
    if (!confirmed || pool.problemCode !== "stale-mirror-disk" || isPoolImported(pool, core.presence.snapshot) || stale === undefined) {
      throw new DiskError("not-applicable", NOT_STALE_ALONE_MESSAGE);
    }
    if (core.leases.holders(poolId, "run").length > 0) throw new DiskError("run-active", "A sync run is queued or running on this pool.");
    core.leases.holdByHand(poolId, core.timings.leaseMs);
    const others = members.filter((member) => member !== stale).map((member) => memberLabel(core.db, member));
    const subject =
      `pool ${pool.name} (GUID ${pool.guid}) read-only from ${memberLabel(core.db, stale)}, which missed the changes made ` +
      `since ${String(stale.missingSince)} while ${others.join(" and ")} was not found`;
    const audited = poolAuditSubject(core.db, pool);
    try {
      await this.#startWake(poolId, "read-only");
      core.audit.record({ action: "pool-open-read-only", ...audited, result: "succeeded", detail: `Opened ${subject}.` });
    } catch (error) {
      // The failure is on the state too.
      const detail = `Opening ${subject} failed: ${toDiskError(error).message}`;
      core.audit.record({ action: "pool-open-read-only", ...audited, result: "failed", detail });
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

  /** The Pool's problem after a wake that imported it whole or degraded, or none. */
  #recordWokenProblem(
    poolId: string,
    woken: { readonly missing: readonly string[]; readonly locked: boolean; readonly wasDegraded: boolean },
    at: string,
  ): void {
    const { db } = this.#core;
    if (woken.missing.length > 0) {
      setPoolProblem(db, poolId, { code: "pool-degraded", message: degradedMessageOf(db, poolId, new Set(woken.missing)), at });
    } else if (woken.wasDegraded) {
      // Still one copy until ZFS has copied the returned Disk back into step; the Pool stays awake meanwhile.
      this.#markStillDegraded(poolId, at);
      this.#status.holdUpkeep(poolId, "resilver");
    } else if (woken.locked) setPoolProblem(db, poolId, { code: "locked", message: LOCKED_MESSAGE, at });
    else clearPoolProblem(db, poolId);
  }

  /** Keeps `pool-degraded` on a Mirror imported whole whose returned member still has `missing_since`. */
  #markStillDegraded(poolId: string, at: string): void {
    const { db } = this.#core;
    if (getPool(db, poolId)?.problemCode === "pool-degraded") return;
    const missing = listPoolMembers(db, poolId).flatMap((member) =>
      member.missingSince === null || member.vdevGuid === null ? [] : [member.vdevGuid],
    );
    setPoolProblem(db, poolId, { code: "pool-degraded", message: degradedMessageOf(db, poolId, new Set(missing)), at });
  }

  /**
   * Once a Mirror's members are back in step, with no resilver running and every member online, `missing_since` and
   * `pool-degraded` are cleared (devices 0007). Checked when a resilver ends, and after a whole wake in case ZFS had
   * nothing to copy.
   */
  #settleResilver(poolId: string): void {
    const core = this.#core;
    const members = listPoolMembers(core.db, poolId);
    // A replace's missing side may have left already, its member deleted, while the Pool still says it is degraded.
    const pool = getPool(core.db, poolId);
    const degraded = pool?.problemCode === "pool-degraded";
    if (!degraded && !members.some((member) => member.missingSince !== null)) return;
    // Nothing is copied onto a Pool open read-only: its stale side stays stale (devices 0012).
    if (pool === undefined || this.isReadOnly(pool)) return;
    const view = this.#status.view(poolId);
    if (view === null || this.#status.runningKind(poolId) !== null || view.state !== "online") return;
    const online = new Set(view.members.filter((member) => member.state === "online").map((member) => member.vdevGuid));
    if (!members.every((member) => member.vdevGuid !== null && online.has(member.vdevGuid))) return;
    clearMembersMissing(core.db, poolId);
    if (degraded) clearPoolProblem(core.db, poolId);
    core.emitPool(poolId);
  }

  #checkScrub(pool: PoolRow): void {
    if (!isPoolImported(pool, this.#core.presence.snapshot)) throw new DiskError("asleep", "The pool is asleep.");
    this.requireWritable(pool.id);
    if (this.#status.runningKind(pool.id) === "resilver") {
      throw new DiskError("resilvering", "This pool is copying data back onto a returned disk.");
    }
  }

  #checkExport(pool: PoolRow, options: ManualSleepOptions): void {
    this.checkManualSleep(pool.id, options);
    if (!isPoolImported(pool, this.#core.presence.snapshot)) throw new DiskError("not-applicable", "The pool is not imported.");
  }

  async #scrubCall(pool: PoolRow, action: "start" | "stop"): Promise<void> {
    const { env } = this.#core;
    try {
      await env.mutate(() => env.helper.call("pool.scrub", { pool: pool.name, action }));
    } catch (error) {
      throw toDiskError(error);
    }
  }

  /** A normal wake joins the one running; a forced or read-only one is the user's own, queued behind it. */
  #startWake(poolId: string, mode: WakeMode): Promise<AwakePool> {
    const running = this.#wakes.get(poolId);
    if (running !== undefined && mode === "normal") return running;
    const pool = requirePool(this.#core.db, poolId);
    const diskIds = this.diskIds(poolId);
    const wake = this.#core.queue.runHolding(lockKeys([poolId], diskIds), () => this.#wakeNow(pool.id, mode));
    if (running === undefined) {
      this.#wakes.set(poolId, wake);
      const forget = (): void => {
        if (this.#wakes.get(poolId) === wake) this.#wakes.delete(poolId);
      };
      wake.then(forget, forget);
    }
    return wake;
  }

  async #wakeNow(poolId: string, mode: WakeMode): Promise<AwakePool> {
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
    const env: PoolWakeEnv = {
      ...core.env,
      step,
      fillMember: (diskId, { vdevGuid, partitionUuid, partitionNumber, wholeDisk }) => {
        fillPoolMember(db, poolId, diskId, { vdevGuid, partitionUuid, partitionNumber, wholeDisk });
      },
      storedMembers: () => listPoolMembers(db, poolId),
      addedDisks: () => listDisks(db),
      recordMirror: (otherSide) => {
        db.transaction((tx) => {
          setPoolLayout(tx, poolId, "mirror", core.now());
          addPoolMember(tx, poolId, otherSide);
        });
      },
    };
    try {
      // Read before this wake marks a member missing: a Mirror back whole after a degraded spell resilvers.
      const wasDegraded = listPoolMembers(db, poolId).some((member) => member.missingSince !== null);
      const result = await performPoolWake(env, { pool, disks }, { mode });
      const at = core.now();
      for (const { diskId, busId } of result.ports) {
        recordWake(db, diskId, { at, usbPort: busId });
        clearDiskProblem(db, diskId);
      }
      recordPoolName(db, poolId, result.poolName, at);
      recordPoolSpace(db, poolId, { sizeBytes: result.listing.sizeBytes, allocatedBytes: result.listing.allocatedBytes, at });
      for (const vdevGuid of result.missing) markMemberMissing(db, poolId, vdevGuid, at);
      // Read-only, the Pool is an old copy being read, neither degraded nor healed: it keeps `stale-mirror-disk`.
      if (mode !== "read-only") this.#recordWokenProblem(poolId, { missing: result.missing, locked: result.locked, wasDegraded }, at);
      // Queued behind this wake: the wake reports awake first and never waits on the read. A Disk left missing keeps
      // its Health as last read.
      for (const { diskId } of result.ports) this.#health.read(diskId);
      void this.#status.read(poolId).then(() => {
        this.#settleResilver(poolId);
      });
      return { poolId, poolName: result.poolName, poolGuid: result.poolGuid, locked: result.locked };
    } catch (error) {
      const failure = toDiskError(error);
      if (mode === "read-only" && !isPoolProblem(failure.code)) {
        // On the Disks alone: the Pool keeps `stale-mirror-disk`, so it can still be opened read-only (devices 0012).
        core.recordFailure(failure, { diskIds, onPool: false });
        throw failure;
      }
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
