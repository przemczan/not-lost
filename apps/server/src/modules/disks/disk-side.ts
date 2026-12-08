import type { DiskDetail, SleepStep, UpdateDiskBody, UsbDiskListing } from "@notlost/contracts";
import { clearDiskProblem, getDisk, listDisks, setDiskPort, setDiskProblem, updateDiskSettings, type DiskRow } from "@notlost/core";
import type { DevicesCore } from "./devices-core.ts";
import { findInSnapshot, isPoolImported } from "./disk-state.ts";
import { toDiskError } from "./errors.ts";
import { checkLabel } from "./labels.ts";
import { disksOfPool, poolsOfDisk, requireDisk } from "./links.ts";
import { lockKeys } from "./operation-queue.ts";
import type { PoolSide } from "./pool-side.ts";
import { isAddedDisk } from "./recognition.ts";
import { performPowerDown } from "./sleep.ts";
import { DiskError, type ManualSleepOptions } from "./types.ts";

/** The Disk side of the devices service (devices 0007): its power, its settings and its recognition. */
export class DiskSide {
  readonly #core: DevicesCore;
  readonly #pools: PoolSide;

  constructor(core: DevicesCore, pools: PoolSide) {
    this.#core = core;
    this.#pools = pools;
  }

  /** Wakes each of the Disk's Pools, except one open read-only, which a wake would refuse (devices 0012). */
  async wakeByHand(diskId: string): Promise<void> {
    requireDisk(this.#core.db, diskId);
    const pools = poolsOfDisk(this.#core.db, diskId).filter((pool) => !this.#pools.isReadOnly(pool));
    await Promise.all(pools.map((pool) => this.#pools.wakeByHand(pool.id)));
  }

  /**
   * Sleeps the Disk, exporting each of its Pools first; refused while any of them has a run or a resilver, or a browse
   * or a scrub unless ended.
   */
  async sleepByHand(diskId: string, options: ManualSleepOptions): Promise<void> {
    const core = this.#core;
    requireDisk(core.db, diskId);
    const pools = poolsOfDisk(core.db, diskId);
    const poolIds = pools.map((pool) => pool.id);
    for (const poolId of poolIds) this.#pools.checkManualSleep(poolId, options);
    for (const poolId of poolIds) core.leases.endKinds(poolId, ["browse", "hand", "restart"], "sleep", { quiet: true });
    await core.queue.runHolding(lockKeys(poolIds, [diskId]), async () => {
      // A run or a browse may have come in while this sleep waited its turn. A wake by hand since then is queued
      // behind this sleep and keeps its lease.
      for (const poolId of poolIds) this.#pools.checkManualSleep(poolId, options);
      for (const poolId of poolIds) core.leases.endKinds(poolId, ["browse"], "sleep", { quiet: true });
      if (options.stopScrub === true) for (const pool of pools) await this.#pools.stopScrubNow(pool);
      await this.sleepNow(diskId);
    });
  }

  /**
   * The Disk goes to sleep: each of its imported Pools is exported, then it is powered down. The caller holds the
   * Disk's queue and those of its Pools, and has made the manual checks. A failure is saved on the Pool or the Disk.
   */
  async sleepNow(diskId: string): Promise<void> {
    const core = this.#core;
    const disk = requireDisk(core.db, diskId);
    const step = (sleepStep: SleepStep): void => {
      core.setProgress([diskId], { kind: "going-to-sleep", step: sleepStep });
    };
    // The Mirror Pools this sleep exports: their other Disks may sleep too (devices 0007).
    const exportedMirrors: string[] = [];
    try {
      // Each export saves its own failure on its Pool.
      for (const pool of poolsOfDisk(core.db, diskId)) {
        const shared = pool.layout === "mirror" && isPoolImported(pool, core.presence.snapshot);
        await this.#pools.exportNow(pool, [diskId], step).catch((error: unknown) => {
          throw new ExportStopped(error);
        });
        if (shared) exportedMirrors.push(pool.id);
      }
      const { spinDownFailure } = await performPowerDown({ ...core.env, step }, disk);
      if (spinDownFailure === null) clearDiskProblem(core.db, diskId);
      else {
        const message = `The disk is asleep but may still be spinning: ${spinDownFailure}`;
        setDiskProblem(core.db, diskId, { code: "may-be-spinning", message, at: core.now() });
      }
    } catch (error) {
      if (!(error instanceof ExportStopped)) core.recordFailure(toDiskError(error), { diskIds: [diskId], onPool: false });
    } finally {
      await core.finish([diskId]);
    }
    // Queued behind the locks this sleep holds: each checks again at its turn.
    for (const poolId of exportedMirrors) this.sleepIdleDisksOf(poolId, { exported: true });
  }

  /**
   * The last lease of one of its Pools ended, or it was exported by hand (`exported`): each of its Disks sleeps when its
   * setting says so and no Pool on it is held.
   */
  sleepIdleDisksOf(poolId: string, options: { readonly exported?: boolean } = {}): void {
    for (const disk of disksOfPool(this.#core.db, poolId)) this.#sleepWhenIdle(disk, options.exported === true);
  }

  /**
   * A Pool on these Disks was destroyed (devices 0011): each sleeps when its setting says so and no Pool on it is held,
   * as after an export, since NotLost just took that Pool off it.
   */
  sleepIdleDisks(diskIds: readonly string[]): void {
    for (const diskId of diskIds) {
      const disk = getDisk(this.#core.db, diskId);
      if (disk !== undefined) this.#sleepWhenIdle(disk, true);
    }
  }

  /** What a good pass tells about a Disk that is worth saving. */
  learnFrom(disk: DiskRow): void {
    const core = this.#core;
    if (disk.problemCode === "not-found" && findInSnapshot(disk, core.presence.snapshot).kind !== "notFound") {
      clearDiskProblem(core.db, disk.id);
    }
  }

  async confirmPort(diskId: string, busId: string): Promise<void> {
    const core = this.#core;
    const disk = requireDisk(core.db, diskId);
    if (!core.disk(disk).state.candidates.some((candidate) => candidate.busId === busId)) {
      throw new DiskError("not-applicable", "This USB disk is not one of the candidates.");
    }
    setDiskPort(core.db, diskId, busId, core.now());
    await core.presence.refresh();
    core.emitDisk(diskId);
  }

  updateSettings(diskId: string, changes: UpdateDiskBody): DiskDetail {
    const core = this.#core;
    const disk = requireDisk(core.db, diskId);
    const label = changes.label === undefined ? undefined : checkLabel(core.db, changes.label, diskId);
    const updated = updateDiskSettings(
      core.db,
      diskId,
      {
        ...(label === undefined ? {} : { label }),
        ...(changes.sleepWhenIdle === undefined ? {} : { sleepWhenIdle: changes.sleepWhenIdle }),
        ...(changes.spinDownOnSleep === undefined ? {} : { spinDownOnSleep: changes.spinDownOnSleep }),
      },
      core.now(),
    );
    core.emitDisk(diskId);
    return core.disk(updated ?? disk);
  }

  async listUsbDisks(): Promise<UsbDiskListing[]> {
    const core = this.#core;
    const { devices } = await core.env.helper.call("usb.list", {}).catch((error: unknown) => {
      throw toDiskError(error);
    });
    const disks = listDisks(core.db);
    return devices.map((device) => ({
      busId: device.busId,
      vendor: device.vendor,
      product: device.product,
      serial: device.serial,
      model: device.model,
      sizeBytes: device.sizeBytes,
      bound: device.bound,
      addedAs: disks.find((disk) => isAddedDisk(disk, device))?.label ?? null,
    }));
  }

  #sleepWhenIdle(disk: DiskRow, exported: boolean): void {
    const core = this.#core;
    if (core.closed || !disk.sleepWhenIdle) return;
    const held = (): boolean => poolsOfDisk(core.db, disk.id).some((pool) => core.leases.count(pool.id) > 0);
    const pools = poolsOfDisk(core.db, disk.id);
    if (held() || pools.some((pool) => core.leases.keptAwake(pool.id))) return;
    void core.queue
      .runHolding(
        lockKeys(
          pools.map((pool) => pool.id),
          [disk.id],
        ),
        async () => {
          // Re-checked at its turn: a run may have queued up behind the wake or the sleep before this one.
          const current = getDisk(core.db, disk.id);
          if (held() || current === undefined) return;
          await core.presence.refresh();
          const { state } = core.disk(current);
          // A disk that is bound without a Pool imported is not NotLost's to unbind, unless NotLost just exported it.
          if (state.power === "awake" && (state.poolImported || exported)) await this.sleepNow(disk.id);
        },
      )
      .catch(() => undefined);
  }
}

/** An export on the way to a Disk's sleep failed: saved on its Pool already, and the Disk stays awake. */
class ExportStopped extends Error {
  constructor(cause: unknown) {
    super("The export failed.", { cause });
  }
}
