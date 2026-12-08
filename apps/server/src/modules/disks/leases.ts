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
  readonly poolId: string;
  readonly kind: LeaseKind;
  readonly holderId: string;
  readonly keepAwake: boolean;
  readonly timeToLiveMs: number | undefined;
  readonly onEnd: ((reason: BrowseEndReason) => void) | undefined;
  expiresAt: Date | null;
  timer: ReturnType<typeof setTimeout> | undefined;
}

export interface LeaseHooks {
  /** A lease of the Pool was added, touched or ended. */
  readonly onChange: (poolId: string) => void;
  /** The last lease of the Pool ended. */
  readonly onEmpty: (poolId: string) => void;
}

/**
 * The leases that hold Pools, and so keep their Disks awake (devices 0007). They live in memory only (devices 0004);
 * a restart rebuilds them.
 */
export class LeaseBook {
  readonly #clock: Clock;
  readonly #hooks: LeaseHooks;
  readonly #leases = new Map<LeaseId, Lease>();
  /** Pools whose current wake cycle saw a run end with `keepAwake`: their Disks are not slept when idle. */
  readonly #keptAwake = new Set<string>();

  constructor(clock: Clock, hooks: LeaseHooks) {
    this.#clock = clock;
    this.#hooks = hooks;
  }

  acquire(poolId: string, request: LeaseRequest): LeaseId {
    const lease: Lease = {
      id: randomUUID(),
      poolId,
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
    this.#hooks.onChange(poolId);
    return lease.id;
  }

  /** Extends a lease that expires; a run lease has no expiry. Unknown ids are ignored: it may just have ended. */
  touch(id: LeaseId): void {
    const lease = this.#leases.get(id);
    if (lease === undefined) return;
    this.#arm(lease);
    this.#hooks.onChange(lease.poolId);
  }

  /** The `hand` lease of the Pool: taken, or extended when it is held. */
  holdByHand(poolId: string, timeToLiveMs: number): void {
    const held = this.#find(poolId, "hand");
    if (held === undefined) this.acquire(poolId, { kind: "hand", holderId: "hand", timeToLiveMs });
    else this.touch(held.id);
  }

  /** Extends the `hand` lease when there is one; it never takes one. */
  touchHand(poolId: string): void {
    const held = this.#find(poolId, "hand");
    if (held !== undefined) this.touch(held.id);
  }

  release(id: LeaseId): void {
    const lease = this.#leases.get(id);
    if (lease === undefined) return;
    if (lease.kind === "run" && lease.keepAwake) this.#keptAwake.add(lease.poolId);
    this.#end(lease, "ended");
  }

  /**
   * Ends the Pool's leases of the kinds, telling a browse lease's holder why. With `quiet` the Pool's Disks are not
   * slept for being idle: the caller is putting them to sleep itself.
   */
  endKinds(poolId: string, kinds: readonly LeaseKind[], reason: BrowseEndReason, options: { readonly quiet?: boolean } = {}): void {
    for (const lease of this.#ofPool(poolId)) if (kinds.includes(lease.kind)) this.#end(lease, reason, options.quiet === true);
  }

  has(poolId: string, kind: LeaseKind): boolean {
    return this.#find(poolId, kind) !== undefined;
  }

  /** The holders of the Pool's leases of the kind, such as the run ids of its run leases. */
  holders(poolId: string, kind: LeaseKind): string[] {
    return this.#ofPool(poolId)
      .filter((lease) => lease.kind === kind)
      .map((lease) => lease.holderId);
  }

  count(poolId: string): number {
    return this.#ofPool(poolId).length;
  }

  list(poolId: string): DiskLease[] {
    return this.#ofPool(poolId).map((lease) => ({
      id: lease.id,
      kind: lease.kind,
      holderId: lease.holderId,
      expiresAt: lease.expiresAt?.toISOString() ?? null,
      keepAwake: lease.keepAwake,
    }));
  }

  /** Whether a wake cycle's run asked to keep the Pool's Disks awake. */
  keptAwake(poolId: string): boolean {
    return this.#keptAwake.has(poolId);
  }

  /** A new wake cycle starts: the earlier runs' wish to keep the Pool's Disks awake is spent. */
  startCycle(poolId: string): void {
    this.#keptAwake.delete(poolId);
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
      this.#hooks.onChange(lease.poolId);
      if (!quiet && this.count(lease.poolId) === 0) this.#hooks.onEmpty(lease.poolId);
    }
  }

  #find(poolId: string, kind: LeaseKind): Lease | undefined {
    return this.#ofPool(poolId).find((lease) => lease.kind === kind);
  }

  #ofPool(poolId: string): Lease[] {
    return [...this.#leases.values()].filter((lease) => lease.poolId === poolId);
  }
}
