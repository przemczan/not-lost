import type {
  ConfirmationArgument,
  DestroyPoolResponse,
  DiskAddition,
  DiskDetail,
  DiskLayout,
  DiskState,
  DiskSummary,
  PoolDetail,
  PoolScan,
  PoolStatusView,
  PoolSummary,
  RemoveDiskResponse,
  UpdateDiskBody,
  UsbDiskListing,
} from "@notlost/contracts";
import { getDisk, getPool, listDisks, listPools } from "@notlost/core";
import { Additions } from "./addition.ts";
import { DevicesCore, type DiskDevicesOptions } from "./devices-core.ts";
import { DiskSide } from "./disk-side.ts";
import { toSummary } from "./disk-state.ts";
import { HealthReads } from "./health-reads.ts";
import { readDiskLayout } from "./layout.ts";
import { poolsOfDisk, requireDisk, requirePool } from "./links.ts";
import { MirrorDiskChanges } from "./mirror-disk.ts";
import { PoolAdditions } from "./pool-addition.ts";
import { PoolSide } from "./pool-side.ts";
import { PoolStatusReads } from "./pool-status.ts";
import { Preparations } from "./preparation.ts";
import { importedPool } from "./presence.ts";
import type {
  AdditionRequest,
  AwakePool,
  BrowseEndReason,
  DatasetChangeOptions,
  DiskDevices,
  DiskPreparations,
  LeaseId,
  ManualSleepOptions,
  MirrorDiskFlows,
  PoolAdditionFlows,
  PoolLeases,
} from "./types.ts";

export type { DiskDevicesOptions } from "./devices-core.ts";

/** The devices service of devices 0001 to 0007. It starts its presence poll when created. */
export function createDiskDevices(options: DiskDevicesOptions): DiskDevices {
  return new DevicesService(options);
}

class DevicesService implements DiskDevices {
  readonly ready: Promise<void>;
  readonly leases: PoolLeases;
  readonly preparations: DiskPreparations;
  readonly mirrorDisks: MirrorDiskFlows;
  readonly poolAdditions: PoolAdditionFlows;
  readonly #core: DevicesCore;
  readonly #pools: PoolSide;
  readonly #status: PoolStatusReads;
  readonly #disks: DiskSide;
  readonly #additions: Additions;
  readonly #poolAdditions: PoolAdditions;
  #rebuilt = false;

  constructor(options: DiskDevicesOptions) {
    this.#core = new DevicesCore(options, {
      onPass: () => {
        this.#onPass();
      },
      onPoolIdle: (poolId) => {
        this.#disks.sleepIdleDisksOf(poolId);
      },
    });
    const core = this.#core;
    const health = new HealthReads(core);
    this.#status = new PoolStatusReads(core);
    this.#pools = new PoolSide(
      core,
      { health, status: this.#status },
      {
        sleepDiskNow: (diskId) => this.#disks.sleepNow(diskId),
        sleepIdleDisksAfterExport: (poolId) => {
          this.#disks.sleepIdleDisksOf(poolId, { exported: true });
        },
        sleepIdleDisks: (diskIds) => {
          this.#disks.sleepIdleDisks(diskIds);
        },
      },
    );
    this.#disks = new DiskSide(core, this.#pools);
    this.leases = this.#leaseApi();
    this.#additions = new Additions({
      ...core.env,
      db: core.db,
      queue: core.queue,
      onDiskAdded: (diskId) => {
        core.emitDisk(diskId);
        void core.presence.refresh();
      },
    });
    const preparations = new Preparations({
      ...core.env,
      db: core.db,
      queue: core.queue,
      audit: core.audit,
      additions: this.#additions,
      // The prepared disk was added with its Pools imported: it sleeps as its setting says.
      onDiskAdded: (diskId) => {
        for (const pool of poolsOfDisk(core.db, diskId)) this.#disks.sleepIdleDisksOf(pool.id);
      },
    });
    this.preparations = preparations;
    this.mirrorDisks = new MirrorDiskChanges({ core, status: this.#status, preparations });
    this.#poolAdditions = new PoolAdditions({
      core,
      pools: this.#pools,
      sleepIdleDisks: (diskIds) => {
        this.#disks.sleepIdleDisks(diskIds);
      },
    });
    this.poolAdditions = this.#poolAdditions;
    this.ready = core.presence.start();
  }

  list(): DiskSummary[] {
    return listDisks(this.#core.db).map((disk) => toSummary(this.#core.disk(disk)));
  }

  get(diskId: string): DiskDetail | null {
    const disk = getDisk(this.#core.db, diskId);
    return disk === undefined ? null : this.#core.disk(disk);
  }

  async layout(diskId: string, options: { readonly onUnreadable?: (error: unknown) => void } = {}): Promise<DiskLayout | null> {
    const disk = getDisk(this.#core.db, diskId);
    if (disk === undefined) return null;
    return readDiskLayout(this.#core, disk, options.onUnreadable ?? (() => undefined));
  }

  state(diskId: string): DiskState {
    return this.#core.disk(requireDisk(this.#core.db, diskId)).state;
  }

  onStateChange(listener: (state: DiskState) => void): () => void {
    return this.#core.onStateChange(listener);
  }

  onDiskRemoved(listener: (diskId: string) => void): () => void {
    return this.#core.onDiskRemoved(listener);
  }

  listPools(): PoolSummary[] {
    return listPools(this.#core.db).map((pool) => this.#core.pool(pool));
  }

  getPool(poolId: string): PoolDetail | null {
    const pool = getPool(this.#core.db, poolId);
    return pool === undefined ? null : { ...this.#core.pool(pool), createdAt: pool.createdAt, destroy: this.#pools.destroyView(pool) };
  }

  poolDiskIds(poolId: string): string[] {
    requirePool(this.#core.db, poolId);
    return this.#pools.diskIds(poolId);
  }

  isPoolWaking(poolId: string): boolean {
    return this.#pools.isWaking(poolId);
  }

  ensurePoolAwake(poolId: string, options: { readonly signal?: AbortSignal } = {}): Promise<AwakePool> {
    return this.#pools.ensureAwake(poolId, options.signal);
  }

  requirePoolAwake(poolId: string): AwakePool {
    return this.#pools.requireAwake(poolId);
  }

  requirePoolWritable(poolId: string): void {
    this.#pools.requireWritable(poolId);
  }

  endBrowsing(poolId: string): void {
    this.#core.leases.endKinds(poolId, ["browse"], "sleep");
  }

  wakePool(poolId: string): Promise<void> {
    return this.#pools.wakeByHand(poolId);
  }

  async sleepPool(poolId: string, options: ManualSleepOptions = {}): Promise<void> {
    await this.#pools.sleepByHand(poolId, options);
  }

  async exportPool(poolId: string, options: ManualSleepOptions = {}): Promise<void> {
    await this.#pools.exportByHand(poolId, options);
  }

  async poolStatus(poolId: string): Promise<PoolStatusView | null> {
    requirePool(this.#core.db, poolId);
    return this.#status.fresh(poolId);
  }

  async scrubPool(poolId: string, action: "start" | "stop"): Promise<void> {
    await this.#pools.scrub(poolId, action);
  }

  changePoolDatasets<T>(poolId: string, options: DatasetChangeOptions, work: (pool: AwakePool) => Promise<T>): Promise<T> {
    return this.#pools.changeDatasets(poolId, options, work);
  }

  onScanEnded(listener: (poolId: string, scan: PoolScan) => void): () => void {
    return this.#status.onScanEnded(listener);
  }

  async importAnyway(poolId: string, options: { readonly confirmed: boolean }): Promise<void> {
    await this.#pools.importAnyway(poolId, options.confirmed);
  }

  async openPoolReadOnly(poolId: string, options: { readonly confirmed: boolean }): Promise<void> {
    await this.#pools.openReadOnly(poolId, options.confirmed);
  }

  destroyPool(poolId: string, confirmation: ConfirmationArgument): Promise<DestroyPoolResponse> {
    return this.#pools.destroyByHand(poolId, confirmation);
  }

  removeDisk(diskId: string): Promise<RemoveDiskResponse> {
    return this.#disks.removeByHand(diskId);
  }

  wake(diskId: string): Promise<void> {
    return this.#disks.wakeByHand(diskId);
  }

  async sleep(diskId: string, options: ManualSleepOptions = {}): Promise<void> {
    await this.#disks.sleepByHand(diskId, options);
  }

  confirmPort(diskId: string, busId: string): Promise<void> {
    return this.#disks.confirmPort(diskId, busId);
  }

  updateSettings(diskId: string, changes: UpdateDiskBody): DiskDetail {
    return this.#disks.updateSettings(diskId, changes);
  }

  listUsbDisks(): Promise<UsbDiskListing[]> {
    return this.#disks.listUsbDisks();
  }

  startAddition(request: AdditionRequest): Promise<string> {
    return this.#additions.start(request);
  }

  getAddition(additionId: string): DiskAddition | null {
    return this.#additions.get(additionId);
  }

  confirmAddition(additionId: string): Promise<void> {
    return this.#additions.confirm(additionId);
  }

  onAdditionChange(listener: (addition: DiskAddition) => void): () => void {
    return this.#additions.onChange(listener);
  }

  close(): void {
    this.#core.closed = true;
    this.#core.presence.stop();
    this.#core.leases.close();
  }

  #leaseApi(): PoolLeases {
    const { db, leases, timings } = this.#core;
    return {
      acquireRun: (poolId, { runId, keepAwake }) => {
        requirePool(db, poolId);
        return leases.acquire(poolId, { kind: "run", holderId: runId, keepAwake });
      },
      acquireBrowse: (poolId, { sessionId, onEnd }: { sessionId: string; onEnd: (reason: BrowseEndReason) => void }): LeaseId => {
        requirePool(db, poolId);
        return leases.acquire(poolId, { kind: "browse", holderId: sessionId, timeToLiveMs: timings.leaseMs, onEnd });
      },
      touch: (leaseId) => {
        leases.touch(leaseId);
      },
      release: (leaseId) => {
        leases.release(leaseId);
      },
      touchHand: (poolId) => {
        leases.touchHand(poolId);
      },
    };
  }

  #onPass(): void {
    const core = this.#core;
    if (core.closed) return;
    const { snapshot, helperAvailable } = core.presence;
    // At start, when the helper connects again, and after a re-import it didn't answer: an Add a pool cut short
    // imports its exported Pools again. One this process is still running is left alone.
    if (snapshot !== null && helperAvailable) void this.#poolAdditions.resume().catch(() => undefined);
    const disks = listDisks(core.db);
    const pools = listPools(core.db);
    if (snapshot !== null && helperAvailable) {
      for (const disk of disks) this.#disks.learnFrom(disk);
      for (const pool of pools) {
        const listing = importedPool(snapshot, pool.guid);
        if (listing !== undefined) this.#pools.learnFrom(pool, listing);
        // Exported, slept or unplugged: its scan and its upkeep lease are over.
        else this.#status.forget(pool.id);
      }
      if (!this.#rebuilt) {
        this.#rebuilt = true;
        this.#pools.holdAfterRestart(pools);
      }
      // After the restart leases, so a scan already running then takes its upkeep lease beside them.
      for (const pool of pools) if (importedPool(snapshot, pool.guid) !== undefined) this.#status.refresh(pool.id);
    }
    for (const disk of disks) core.emitDisk(disk.id);
  }
}
