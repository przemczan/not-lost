import type { HostPoolStatus, PoolScan, PoolScanKind, PoolStatusMember, PoolStatusView } from "@notlost/contracts";
import { getDisk, getPool, listPoolMembers, removePoolMember } from "@notlost/core";
import type { DevicesCore } from "./devices-core.ts";
import { disksOfPool } from "./links.ts";
import { poolKey } from "./operation-queue.ts";
import { importedPool } from "./presence.ts";

interface LastStatus {
  readonly status: HostPoolStatus;
  readonly readAt: Date;
}

export type ScanEndedListener = (poolId: string, scan: PoolScan) => void;

/**
 * Each imported Pool's last status (devices 0007), kept in memory. It is read through the Pool's queue and only while
 * the Pool is imported, so a read never wakes a Disk or races an export. While a scrub or a resilver runs, the Pool
 * holds an `upkeep` lease, which a read that shows the scan over, or the Pool no longer imported, ends. A failed read
 * keeps the last status and the lease.
 */
export class PoolStatusReads {
  readonly #core: DevicesCore;
  readonly #last = new Map<string, LastStatus>();
  /** The read queued or running of each Pool, which a second request shares. */
  readonly #reading = new Map<string, Promise<void>>();
  readonly #listeners = new Set<ScanEndedListener>();

  constructor(core: DevicesCore) {
    this.#core = core;
  }

  /** Called when a read shows the Pool's scrub or resilver over. Returns the unsubscribe. */
  onScanEnded(listener: ScanEndedListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The scan the last read showed running: a scrub, a resilver, or none. */
  runningKind(poolId: string): PoolScanKind | null {
    return this.#core.scans.get(poolId)?.kind ?? null;
  }

  /** On a good presence pass, for an imported Pool: reads again once the last read is old enough. */
  refresh(poolId: string): void {
    const core = this.#core;
    // A wake reads the status itself when it is done; a sleep ends it.
    if (disksOfPool(core.db, poolId).some((disk) => core.progress.has(disk.id))) return;
    const every = core.scans.has(poolId) ? core.timings.poolStatusScanMs : core.timings.poolStatusIdleMs;
    if (this.#age(poolId) >= every) void this.read(poolId);
  }

  /** For a request: the last status, read again first when it is older than `poolStatusFreshMs`. */
  async fresh(poolId: string): Promise<PoolStatusView | null> {
    if (this.#listing(poolId) === undefined) return null;
    if (this.#age(poolId) >= this.#core.timings.poolStatusFreshMs) await this.read(poolId);
    return this.view(poolId);
  }

  /** The last status as the API shows it; null when none was read or the Pool isn't imported. */
  view(poolId: string): PoolStatusView | null {
    const { db } = this.#core;
    const last = this.#last.get(poolId);
    if (last === undefined || this.#listing(poolId) === undefined) return null;
    const stored = listPoolMembers(db, poolId);
    const members = last.status.members.map((member): PoolStatusMember => {
      // A member is matched by its vdev GUID (devices 0006), never by the kernel name, which moves between boots.
      const own = stored.find((candidate) => candidate.vdevGuid === member.vdevGuid);
      const diskId = own?.diskId ?? null;
      const diskLabel = diskId === null ? null : (getDisk(db, diskId)?.label ?? null);
      return { ...member, diskId, diskLabel, missingSince: own?.missingSince ?? null };
    });
    const { state, scan, dataErrors, message } = last.status;
    return { state, members, scan: scan === null ? null : { ...scan }, dataErrors, message, readAt: last.readAt.toISOString() };
  }

  /** Queues a read on the Pool's queue; it never fails. A read queued or running already is shared. */
  read(poolId: string): Promise<void> {
    const core = this.#core;
    const running = this.#reading.get(poolId);
    if (running !== undefined) return running;
    if (core.closed) return Promise.resolve();
    const reading = core.queue
      .run(poolKey(poolId), () => this.#readNow(poolId))
      .catch(() => undefined)
      .finally(() => {
        this.#reading.delete(poolId);
      });
    this.#reading.set(poolId, reading);
    return reading;
  }

  /** The `upkeep` lease of the Pool, held by the scan's kind with no time limit (devices 0007). */
  holdUpkeep(poolId: string, kind: PoolScanKind): void {
    const { leases } = this.#core;
    const held = leases.list(poolId).find((lease) => lease.kind === "upkeep");
    if (held?.holderId === kind) return;
    if (held !== undefined) leases.endKinds(poolId, ["upkeep"], "ended", { quiet: true });
    leases.acquire(poolId, { kind: "upkeep", holderId: kind });
  }

  /**
   * Attach or Replace started a resilver (devices spec): the Pool holds its `upkeep` lease from now, and the next read
   * that shows the resilver over ends it, even one that ended before that read.
   */
  expectResilver(poolId: string): void {
    this.#core.scans.set(poolId, { kind: "resilver", progress: 0, startedAt: this.#core.now() });
    this.holdUpkeep(poolId, "resilver");
  }

  /**
   * The Pool is no longer imported: its status and its `upkeep` lease end. With `quiet` its Disks are not slept for
   * being idle: the caller decides.
   */
  forget(poolId: string, options: { readonly quiet?: boolean } = {}): void {
    const core = this.#core;
    const known = this.#last.has(poolId) || core.scans.has(poolId);
    this.#last.delete(poolId);
    core.scans.delete(poolId);
    core.leases.endKinds(poolId, ["upkeep"], "ended", options);
    if (known) core.emitPool(poolId);
  }

  async #readNow(poolId: string): Promise<void> {
    const core = this.#core;
    if (core.closed || getPool(core.db, poolId) === undefined) return;
    // The export ahead of it in the queue has looked at the host again, so this is up to date.
    const listing = this.#listing(poolId);
    if (listing === undefined) {
      this.forget(poolId);
      return;
    }
    const { status } = await core.env.helper.call("pool.status", { pool: listing.name });
    if (core.closed) return;
    this.#record(poolId, status);
  }

  #record(poolId: string, status: HostPoolStatus): void {
    const core = this.#core;
    const now = core.clock();
    const before = core.scans.get(poolId);
    this.#last.set(poolId, { status, readAt: now });
    const { scan } = status;
    if (scan?.state === "running") {
      core.scans.set(poolId, { kind: scan.kind, progress: scan.progress, startedAt: scan.startedAt });
      this.holdUpkeep(poolId, scan.kind);
    } else {
      core.scans.delete(poolId);
      const ended =
        before === undefined
          ? null
          : (scan ?? { ...before, state: "canceled", finishedAt: now.toISOString(), bytesRepaired: 0, errors: 0 });
      // By the host's last scan rather than this server's, so a resilver that ended while the server was down counts.
      if (scan?.kind === "resilver" && scan.state === "finished") this.#removeDetached(poolId, status);
      core.leases.endKinds(poolId, ["upkeep"], "ended");
      if (ended !== null) this.#tellEnded(poolId, { ...ended });
    }
    core.emitPool(poolId);
  }

  /**
   * A finished resilver: each stored member ZFS no longer lists, such as the side a replace detached, is deleted, and
   * its Disk forgotten when it then holds no Pool, kept otherwise (devices spec, 0011). Only while two members the
   * status lists stay, so a status that lists none of them deletes nothing.
   */
  #removeDetached(poolId: string, status: HostPoolStatus): void {
    const core = this.#core;
    const listed = new Set(status.members.map((member) => member.vdevGuid));
    const stored = listPoolMembers(core.db, poolId);
    const gone = stored.flatMap((member) => (member.vdevGuid === null || listed.has(member.vdevGuid) ? [] : [member.vdevGuid]));
    if (gone.length === 0 || stored.length - gone.length < 2) return;
    for (const vdevGuid of gone) {
      const removed = removePoolMember(core.db, poolId, vdevGuid);
      if (removed?.disk == null) continue;
      if (removed.fate === "forgotten") core.emitDiskRemoved(removed.disk.id);
      else core.emitDisk(removed.disk.id);
    }
  }

  #tellEnded(poolId: string, scan: PoolScan): void {
    for (const listener of this.#listeners) {
      try {
        listener(poolId, scan);
      } catch {
        // A listener's bug never stops the reads.
      }
    }
  }

  #age(poolId: string): number {
    const last = this.#last.get(poolId);
    return last === undefined ? Number.POSITIVE_INFINITY : this.#core.clock().getTime() - last.readAt.getTime();
  }

  #listing(poolId: string): ReturnType<typeof importedPool> {
    const pool = getPool(this.#core.db, poolId);
    return pool === undefined ? undefined : importedPool(this.#core.presence.snapshot, pool.guid);
  }
}
