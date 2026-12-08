import type { DiskDetail, DiskProgress, DiskState, PoolSummary, RunningPoolScan } from "@notlost/contracts";
import {
  clearDiskProblem,
  clearPoolProblem,
  getDisk,
  getHealth,
  getPool,
  listPoolMembers,
  setDiskProblem,
  setPoolProblem,
  type Database,
  type Db,
  type DiskRow,
  type PoolRow,
} from "@notlost/core";
import type { Clock } from "../../clock.ts";
import type { HelperClient } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import { diskRemoveView } from "./disk-remove.ts";
import { deriveDiskState, derivePool, findInSnapshot, toDetail } from "./disk-state.ts";
import { isPersistedProblem } from "./errors.ts";
import { LeaseBook } from "./leases.ts";
import { disksOfPool, poolsOfDisk } from "./links.ts";
import { busyRetrier, OperationQueue } from "./operation-queue.ts";
import type { OperationEnv } from "./operations.ts";
import { PresenceTracker } from "./presence.ts";
import { defaultDiskTimings, delay, type DiskTimings } from "./timings.ts";
import type { DiskError } from "./types.ts";

export interface DiskDevicesOptions {
  readonly database: Database;
  readonly helper: HelperClient;
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: Clock;
  readonly timings?: Partial<DiskTimings>;
}

export interface CoreHooks {
  /** A presence pass ended, good or not. */
  readonly onPass: () => void;
  /** The last lease of the Pool ended. */
  readonly onPoolIdle: (poolId: string) => void;
}

type StateListener = (state: DiskState) => void;

/**
 * What the Disk side and the Pool side of the devices service share: the database, the helper environment, the two
 * kinds of operation queue, the presence poll, the leases, the progress of each Disk, and the state the listeners see.
 */
export class DevicesCore {
  readonly db: Db;
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: Clock;
  readonly timings: DiskTimings;
  readonly env: OperationEnv;
  readonly queue = new OperationQueue();
  readonly presence: PresenceTracker;
  readonly leases: LeaseBook;
  /** Each Disk's operation in progress; a Pool's wake or export shows on each of its Disks. */
  readonly progress = new Map<string, DiskProgress>();
  /** The scrub or resilver each imported Pool's last status read showed running; kept by `PoolStatusReads`. */
  readonly scans = new Map<string, RunningPoolScan>();
  closed = false;
  readonly #listeners = new Set<StateListener>();
  readonly #lastEmitted = new Map<string, string>();
  readonly #removedListeners = new Set<(diskId: string) => void>();

  constructor(options: DiskDevicesOptions, hooks: CoreHooks) {
    this.db = options.database.db;
    this.audit = options.audit;
    this.clock = options.clock;
    this.timings = { ...defaultDiskTimings, ...options.timings };
    this.env = {
      helper: options.helper,
      clock: this.clock,
      timings: this.timings,
      delay,
      mutate: busyRetrier(this.clock, this.timings),
    };
    this.leases = new LeaseBook(this.clock, {
      onChange: (poolId) => {
        this.emitPool(poolId);
      },
      onEmpty: (poolId) => {
        hooks.onPoolIdle(poolId);
      },
    });
    this.presence = new PresenceTracker(options.helper, this.timings.presenceIntervalMs, hooks.onPass);
  }

  now(): string {
    return this.clock().toISOString();
  }

  pool(pool: PoolRow): PoolSummary {
    const { snapshot } = this.presence;
    const members = listPoolMembers(this.db, pool.id).map((member) => {
      const disk = member.diskId === null ? undefined : getDisk(this.db, member.diskId);
      return {
        ...member,
        diskLabel: disk?.label ?? null,
        diskFound: disk !== undefined && findInSnapshot(disk, snapshot).kind !== "notFound",
      };
    });
    return derivePool({ pool, members, snapshot, leases: this.leases, scan: this.scans.get(pool.id) ?? null });
  }

  disk(disk: DiskRow): DiskDetail {
    const pools = poolsOfDisk(this.db, disk.id).map((pool) => this.pool(pool));
    const state = deriveDiskState(
      {
        disk,
        pools,
        snapshot: this.presence.snapshot,
        helperAvailable: this.presence.helperAvailable,
        progress: this.progress.get(disk.id) ?? null,
        health: getHealth(this.db, disk.id),
      },
      this.clock(),
    );
    return toDetail(disk, pools, state, diskRemoveView(this, disk));
  }

  onStateChange(listener: StateListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Tells the listeners when the Disk's state, settings or Pools differ from what they were last told. */
  emitDisk(diskId: string): void {
    if (this.closed) return;
    const disk = getDisk(this.db, diskId);
    if (disk === undefined) return;
    const detail = this.disk(disk);
    // The problem's time of a derived problem moves with the clock; it is not a change.
    const key = JSON.stringify({
      ...detail,
      state: { ...detail.state, problem: detail.state.problem && { ...detail.state.problem, at: "" } },
    });
    if (this.#lastEmitted.get(diskId) === key) return;
    this.#lastEmitted.set(diskId, key);
    for (const listener of this.#listeners) listener(detail.state);
  }

  onDiskRemoved(listener: (diskId: string) => void): () => void {
    this.#removedListeners.add(listener);
    return () => this.#removedListeners.delete(listener);
  }

  /** Tells the listeners the Disk was forgotten (devices 0011); its rows are gone already. */
  emitDiskRemoved(diskId: string): void {
    this.progress.delete(diskId);
    this.#lastEmitted.delete(diskId);
    if (this.closed) return;
    for (const listener of this.#removedListeners) listener(diskId);
  }

  /** A Pool shows on each of its Disks. */
  emitPool(poolId: string): void {
    for (const disk of disksOfPool(this.db, poolId)) this.emitDisk(disk.id);
  }

  setProgress(diskIds: readonly string[], progress: DiskProgress): void {
    for (const diskId of diskIds) this.progress.set(diskId, progress);
    for (const diskId of diskIds) this.emitDisk(diskId);
  }

  /** Looks at the host again while the progress still shows, so the state never goes back to stale facts. */
  async finish(diskIds: readonly string[]): Promise<void> {
    await this.presence.refresh();
    for (const diskId of diskIds) this.progress.delete(diskId);
    for (const diskId of diskIds) this.emitDisk(diskId);
  }

  /**
   * Saves a failure that is a problem on the Pool, or on each of the Disks, as `onPool` says. The other side's problem
   * from an earlier operation is cleared: the last failure is the one shown, since a Disk's own problem hides its Pool's.
   */
  recordFailure(
    failure: DiskError,
    target: { readonly poolId?: string; readonly diskIds: readonly string[]; readonly onPool: boolean },
  ): void {
    if (!isPersistedProblem(failure.code)) return;
    const problem = { code: failure.code, message: failure.message, at: this.now() };
    const poolId = target.poolId !== undefined && getPool(this.db, target.poolId) !== undefined ? target.poolId : undefined;
    if (target.onPool && poolId !== undefined) {
      setPoolProblem(this.db, poolId, problem);
      for (const diskId of target.diskIds) clearDiskProblem(this.db, diskId);
      return;
    }
    for (const diskId of target.diskIds) setDiskProblem(this.db, diskId, problem);
    if (poolId !== undefined) clearPoolProblem(this.db, poolId);
  }
}
