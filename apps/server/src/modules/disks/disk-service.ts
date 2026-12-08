import type { DiskAddition, DiskDetail, DiskState, DiskSummary, PoolSummary, UpdateDiskBody, UsbDiskListing } from "@notlost/contracts";
import { getDisk, getPool, listDisks, listPools } from "@notlost/core";
import { Additions } from "./addition.ts";
import { DevicesCore, type DiskDevicesOptions } from "./devices-core.ts";
import { DiskSide } from "./disk-side.ts";
import { toSummary } from "./disk-state.ts";
import { HealthReads } from "./health-reads.ts";
import { requireDisk, requirePool } from "./links.ts";
import { PoolSide } from "./pool-side.ts";
import { importedPool } from "./presence.ts";
import type { AdditionRequest, AwakePool, BrowseEndReason, DiskDevices, LeaseId, PoolLeases } from "./types.ts";

export type { DiskDevicesOptions } from "./devices-core.ts";

/** The devices service of devices 0001 to 0007. It starts its presence poll when created. */
export function createDiskDevices(options: DiskDevicesOptions): DiskDevices {
  return new DevicesService(options);
}

class DevicesService implements DiskDevices {
  readonly ready: Promise<void>;
  readonly leases: PoolLeases;
  readonly #core: DevicesCore;
  readonly #pools: PoolSide;
  readonly #disks: DiskSide;
  readonly #additions: Additions;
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
    this.#pools = new PoolSide(core, health, { sleepDiskNow: (diskId) => this.#disks.sleepNow(diskId) });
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
    this.ready = core.presence.start();
  }

  list(): DiskSummary[] {
    return listDisks(this.#core.db).map((disk) => toSummary(this.#core.disk(disk)));
  }

  get(diskId: string): DiskDetail | null {
    const disk = getDisk(this.#core.db, diskId);
    return disk === undefined ? null : this.#core.disk(disk);
  }

  state(diskId: string): DiskState {
    return this.#core.disk(requireDisk(this.#core.db, diskId)).state;
  }

  onStateChange(listener: (state: DiskState) => void): () => void {
    return this.#core.onStateChange(listener);
  }

  listPools(): PoolSummary[] {
    return listPools(this.#core.db).map((pool) => this.#core.pool(pool));
  }

  getPool(poolId: string): PoolSummary | null {
    const pool = getPool(this.#core.db, poolId);
    return pool === undefined ? null : this.#core.pool(pool);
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

  endBrowsing(poolId: string): void {
    this.#core.leases.endKinds(poolId, ["browse"], "sleep");
  }

  wakePool(poolId: string): Promise<void> {
    return this.#pools.wakeByHand(poolId);
  }

  async sleepPool(poolId: string, options: { readonly endBrowsing?: boolean } = {}): Promise<void> {
    await this.#pools.sleepByHand(poolId, options.endBrowsing === true);
  }

  async importAnyway(poolId: string, options: { readonly confirmed: boolean }): Promise<void> {
    await this.#pools.importAnyway(poolId, options.confirmed);
  }

  wake(diskId: string): Promise<void> {
    return this.#disks.wakeByHand(diskId);
  }

  async sleep(diskId: string, options: { readonly endBrowsing?: boolean } = {}): Promise<void> {
    await this.#disks.sleepByHand(diskId, options.endBrowsing === true);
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
    const disks = listDisks(core.db);
    const pools = listPools(core.db);
    if (snapshot !== null && helperAvailable) {
      for (const disk of disks) this.#disks.learnFrom(disk);
      for (const pool of pools) {
        const listing = importedPool(snapshot, pool.guid);
        if (listing !== undefined) this.#pools.learnFrom(pool, listing);
      }
      if (!this.#rebuilt) {
        this.#rebuilt = true;
        this.#pools.holdAfterRestart(pools);
      }
    }
    for (const disk of disks) core.emitDisk(disk.id);
  }
}
