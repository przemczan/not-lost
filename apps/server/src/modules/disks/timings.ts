import { WAKE_LIMIT_MS } from "@notlost/contracts";

/** The fixed numbers of devices 0002 and 0004; tests shorten them. */
export interface DiskTimings {
  /** How often the presence poller looks at the host. */
  readonly presenceIntervalMs: number;
  /** How often a wake or an addition looks for the pool. */
  readonly wakePollMs: number;
  readonly wakeLimitMs: number;
  /** How long a browse, hand or restart lease lives after its last touch. */
  readonly leaseMs: number;
  /** How long a `Busy` helper call is retried. */
  readonly busyRetryLimitMs: number;
  readonly busyBackoffStartMs: number;
  readonly busyBackoffMaxMs: number;
  /** Space is written again after this long even if it did not change. */
  readonly spaceRefreshMs: number;
  /** While a disk stays awake, its health is read again once the last read is this old (devices 0005). */
  readonly healthRefreshMs: number;
  /** An imported Pool's status is read again once the last read is this old while a scrub or resilver runs. */
  readonly poolStatusScanMs: number;
  /** And this old while none runs. */
  readonly poolStatusIdleMs: number;
  /** A request for the status reads it again once the last read is this old. */
  readonly poolStatusFreshMs: number;
}

export const defaultDiskTimings: DiskTimings = {
  presenceIntervalMs: 5000,
  wakePollMs: 2000,
  wakeLimitMs: WAKE_LIMIT_MS,
  leaseMs: 10 * 60_000,
  busyRetryLimitMs: 30_000,
  busyBackoffStartMs: 250,
  busyBackoffMaxMs: 2000,
  spaceRefreshMs: 60_000,
  healthRefreshMs: 60 * 60_000,
  poolStatusScanMs: 10_000,
  poolStatusIdleMs: 60_000,
  poolStatusFreshMs: 5000,
};

/** A timer that a test with fake timers moves. */
export function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
