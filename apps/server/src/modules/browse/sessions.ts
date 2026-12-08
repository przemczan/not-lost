import { randomUUID } from "node:crypto";
import type { DiskDevices, LeaseId, PoolLeases } from "../disks/index.ts";
import type { Timers, TimerHandle } from "../sync/runs/env.ts";
import type { Dataset, Listing } from "./listing.ts";
import { BrowseError } from "./types.ts";

/** How often an open download touches its session's lease, so a long download keeps the disk awake. */
export const DOWNLOAD_TOUCH_MS = 60_000;

const MAX_CACHED_LISTINGS = 4;

/** What browsing needs of the disk devices service. */
export interface BrowseDisks extends Pick<DiskDevices, "isPoolWaking" | "requirePoolAwake" | "endBrowsing"> {
  readonly leases: Pick<PoolLeases, "acquireBrowse" | "touch">;
}

/** The last few listings read in a session, least recently used first; page 2 onwards is served from here. */
export class ListingCache {
  readonly #listings = new Map<string, Listing>();

  get(key: string): Listing | undefined {
    const listing = this.#listings.get(key);
    if (listing === undefined) return undefined;
    this.#listings.delete(key);
    this.#listings.set(key, listing);
    return listing;
  }

  set(key: string, listing: Listing): void {
    this.#listings.delete(key);
    this.#listings.set(key, listing);
    for (const oldest of this.#listings.keys()) {
      if (this.#listings.size <= MAX_CACHED_LISTINGS) break;
      this.#listings.delete(oldest);
    }
  }

  clear(): void {
    this.#listings.clear();
  }
}

/** One Pool's browse session, shared by every tab that browses it (browse 0002, devices 0007). */
export interface BrowseSession {
  readonly sessionId: string;
  readonly poolId: string;
  readonly poolName: string;
  readonly leaseId: LeaseId;
  /** Set when the lease ended: reads in it are refused with `session-ended`. */
  closed: boolean;
  /** Each snapshot read in a snapshot view, as `dataset@name` (browse 0006). */
  readonly viewedSnapshots: Set<string>;
  /** Every helper call and download in flight; aborted when the session ends. */
  readonly open: Set<AbortController>;
  readonly listings: ListingCache;
  /** The pool's datasets, read again by each first page of a listing and used by the requests in between. */
  datasets: Promise<readonly Dataset[]> | null;
}

const sessionEnded = (): BrowseError => new BrowseError("session-ended", "The browse session ended. Open the folder again.");

/** Rejects with the signal's reason once it aborts. */
export function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

/** The browse sessions, one per Pool, each holding a `browse` lease on its Pool (browse 0002, devices 0004, 0007). */
export class BrowseSessions {
  readonly #disks: BrowseDisks;
  readonly #timers: Timers;
  readonly #sessions = new Map<string, BrowseSession>();

  constructor(disks: BrowseDisks, timers: Timers) {
    this.#disks = disks;
    this.#timers = timers;
  }

  /**
   * Checks that the Pool is imported and unlocked, never waking it, then reuses its session or opens one, and touches
   * the lease. Throws `BrowseError` for a Pool that can't be browsed now, `DiskError("unknown-pool")` for an unknown one.
   */
  enter(poolId: string): BrowseSession {
    if (this.#disks.isPoolWaking(poolId)) throw new BrowseError("waking", "The disk is waking up. Try again shortly.");
    const awake = this.#disks.requirePoolAwake(poolId);
    if (awake.locked) throw new BrowseError("locked", "The disk has an encrypted dataset and is locked, so it can't be browsed.");
    const session = this.#sessions.get(poolId) ?? this.#open(poolId, awake.poolName);
    this.#disks.leases.touch(session.leaseId);
    return session;
  }

  /** The snapshots read in the Pool's open session, as `dataset@name`. */
  viewed(poolId: string): ReadonlySet<string> {
    return this.#sessions.get(poolId)?.viewedSnapshots ?? new Set();
  }

  /** Ends the Pool's session, if any, through the disks service, which calls the lease's `onEnd`. Throws for an unknown Pool. */
  end(poolId: string): void {
    this.#disks.isPoolWaking(poolId);
    this.#disks.endBrowsing(poolId);
  }

  /**
   * Runs `work` with a signal that aborts when the session ends or after `limitMs`. A helper that ignores the signal
   * can't hold the request: the abort settles it at once.
   */
  async guarded<T>(session: BrowseSession, limitMs: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (session.closed) throw sessionEnded();
    const controller = new AbortController();
    session.open.add(controller);
    const timer = this.#timers.setTimeout(() => {
      controller.abort(new BrowseError("timed-out", "The disk did not answer in time."));
    }, limitMs);
    const working = work(controller.signal);
    // Settled by the abort first, its own late rejection must not go unhandled.
    working.catch(() => undefined);
    try {
      return await Promise.race([working, whenAborted(controller.signal)]);
    } catch (error) {
      throw controller.signal.aborted && controller.signal.reason instanceof BrowseError ? controller.signal.reason : error;
    } finally {
      this.#timers.clearTimeout(timer);
      session.open.delete(controller);
    }
  }

  /**
   * Registers a download's controller in the session, aborted with `session-ended` when it ends, and touches the lease
   * every minute until the returned release is called.
   */
  holdDownload(session: BrowseSession, controller: AbortController): () => void {
    if (session.closed) throw sessionEnded();
    session.open.add(controller);
    const touching: TimerHandle = this.#timers.setInterval(() => {
      this.#disks.leases.touch(session.leaseId);
    }, DOWNLOAD_TOUCH_MS);
    return () => {
      this.#timers.clearInterval(touching);
      session.open.delete(controller);
    };
  }

  /** Aborts every session's work. The leases are left to the disks service, which closes after this. */
  close(): void {
    for (const session of this.#sessions.values()) this.#ended(session);
  }

  #open(poolId: string, poolName: string): BrowseSession {
    const sessionId = randomUUID();
    let session: BrowseSession | undefined;
    const leaseId = this.#disks.leases.acquireBrowse(poolId, {
      sessionId,
      onEnd: () => {
        if (session !== undefined) this.#ended(session);
      },
    });
    session = {
      sessionId,
      poolId,
      poolName,
      leaseId,
      closed: false,
      viewedSnapshots: new Set(),
      open: new Set(),
      listings: new ListingCache(),
      datasets: null,
    };
    this.#sessions.set(poolId, session);
    return session;
  }

  /** Runs synchronously when the lease ends: new reads are refused and open ones aborted (browse 0002). */
  #ended(session: BrowseSession): void {
    session.closed = true;
    if (this.#sessions.get(session.poolId) === session) this.#sessions.delete(session.poolId);
    const controllers = [...session.open];
    session.open.clear();
    session.listings.clear();
    session.viewedSnapshots.clear();
    session.datasets = null;
    for (const controller of controllers) controller.abort(sessionEnded());
  }
}
