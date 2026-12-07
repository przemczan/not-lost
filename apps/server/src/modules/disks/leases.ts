import { randomUUID } from "node:crypto";
import type { DiskLease, LeaseKind } from "@notlost/contracts";
import type { Clock } from "../../clock.ts";
import type { BrowseEndReason, LeaseId } from "./types.ts";

export interface LeaseRequest {
  readonly kind: LeaseKind;
  readonly holderId: string;
  readonly keepAwake?: boolean;
  /** Ends this long after the last touch; none for a run, which its holder releases. */
  readonly timeToLiveMs?: number;
  readonly onEnd?: (reason: BrowseEndReason) => void;
}

interface Lease {
  readonly id: LeaseId;
  readonly diskId: string;
  readonly kind: LeaseKind;
  readonly holderId: string;
  readonly keepAwake: boolean;
  readonly timeToLiveMs: number | undefined;
  readonly onEnd: ((reason: BrowseEndReason) => void) | undefined;
  expiresAt: Date | null;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export interface LeaseHooks {
  /** A lease was added, touched or ended. */
  readonly onChange: (diskId: string) => void;
  /** The last lease of the disk ended. */
  readonly onEmpty: (diskId: string) => void;
}

/** The leases that keep disks awake. They live in memory only (devices 0004); a restart rebuilds them. */
export class LeaseBook {
  readonly #clock: Clock;
  readonly #hooks: LeaseHooks;
  readonly #leases = new Map<LeaseId, Lease>();
  /** Disks whose current wake cycle saw a run end with `keepAwake`: they are not slept when idle. */
  readonly #keptAwake = new Set<string>();

  constructor(clock: Clock, hooks: LeaseHooks) {
    this.#clock = clock;
    this.#hooks = hooks;
  }

  acquire(diskId: string, request: LeaseRequest): LeaseId {
    const lease: Lease = {
      id: randomUUID(),
      diskId,
      kind: request.kind,
      holderId: request.holderId,
      keepAwake: request.keepAwake ?? false,
      timeToLiveMs: request.timeToLiveMs,
      onEnd: request.onEnd,
      expiresAt: null,
      timer: undefined,
    };
    this.#leases.set(lease.id, lease);
    this.#arm(lease);
    this.#hooks.onChange(diskId);
    return lease.id;
  }

  /** Extends a lease that expires; a run lease has no expiry. Unknown ids are ignored: it may just have ended. */
  touch(id: LeaseId): void {
    const lease = this.#leases.get(id);
    if (lease === undefined) return;
    this.#arm(lease);
    this.#hooks.onChange(lease.diskId);
  }

  /** The `hand` lease of the disk: taken, or extended when it is held. */
  holdByHand(diskId: string, timeToLiveMs: number): void {
    const held = this.#find(diskId, "hand");
    if (held === undefined) this.acquire(diskId, { kind: "hand", holderId: "hand", timeToLiveMs });
    else this.touch(held.id);
  }

  /** Extends the `hand` lease when there is one; it never takes one. */
  touchHand(diskId: string): void {
    const held = this.#find(diskId, "hand");
    if (held !== undefined) this.touch(held.id);
  }

  release(id: LeaseId): void {
    const lease = this.#leases.get(id);
    if (lease === undefined) return;
    if (lease.kind === "run" && lease.keepAwake) this.#keptAwake.add(lease.diskId);
    this.#end(lease, "ended");
  }

  /**
   * Ends the leases of the kinds, telling a browse lease's holder why. With `quiet` the disk is not slept for being
   * idle: the caller is putting it to sleep itself.
   */
  endKinds(diskId: string, kinds: readonly LeaseKind[], reason: BrowseEndReason, options: { readonly quiet?: boolean } = {}): void {
    for (const lease of this.#ofDisk(diskId)) if (kinds.includes(lease.kind)) this.#end(lease, reason, options.quiet === true);
  }

  has(diskId: string, kind: LeaseKind): boolean {
    return this.#find(diskId, kind) !== undefined;
  }

  count(diskId: string): number {
    return this.#ofDisk(diskId).length;
  }

  list(diskId: string): DiskLease[] {
    return this.#ofDisk(diskId).map((lease) => ({
      id: lease.id,
      kind: lease.kind,
      holderId: lease.holderId,
      expiresAt: lease.expiresAt?.toISOString() ?? null,
      keepAwake: lease.keepAwake,
    }));
  }

  /** Whether a wake cycle's run asked to keep the disk awake. */
  keptAwake(diskId: string): boolean {
    return this.#keptAwake.has(diskId);
  }

  /** A new wake cycle starts: the earlier runs' wish to keep the disk awake is spent. */
  startCycle(diskId: string): void {
    this.#keptAwake.delete(diskId);
  }

  close(): void {
    for (const lease of this.#leases.values()) clearTimeout(lease.timer);
    this.#leases.clear();
  }

  #arm(lease: Lease): void {
    clearTimeout(lease.timer);
    if (lease.timeToLiveMs === undefined) return;
    lease.expiresAt = new Date(this.#clock().getTime() + lease.timeToLiveMs);
    lease.timer = setTimeout(() => {
      this.#end(lease, "timeout");
    }, lease.timeToLiveMs);
  }

  #end(lease: Lease, reason: BrowseEndReason, quiet = false): void {
    if (!this.#leases.delete(lease.id)) return;
    clearTimeout(lease.timer);
    try {
      lease.onEnd?.(reason);
    } finally {
      this.#hooks.onChange(lease.diskId);
      if (!quiet && this.count(lease.diskId) === 0) this.#hooks.onEmpty(lease.diskId);
    }
  }

  #find(diskId: string, kind: LeaseKind): Lease | undefined {
    return this.#ofDisk(diskId).find((lease) => lease.kind === kind);
  }

  #ofDisk(diskId: string): Lease[] {
    return [...this.#leases.values()].filter((lease) => lease.diskId === diskId);
  }
}
