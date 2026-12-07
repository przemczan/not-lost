import type { RunLogLimits } from "@notlost/core";

/** The fixed numbers of sync 0006: not user settings in v1. */
export const RUN_LOG_MAX_LINES = 20_000;
export const RUN_LOG_HEAD_LINES = 10_000;
export const RUN_LOG_RETENTION_DAYS = 90;

export const runLogLimits: RunLogLimits = { maxLines: RUN_LOG_MAX_LINES, headLines: RUN_LOG_HEAD_LINES };

/** Copied lines are committed in batches (platform 0011): whichever comes first. */
export const RUN_LOG_BATCH_MS = 250;
export const RUN_LOG_BATCH_LINES = 500;

/** The progress numbers join a batch, and the run's change is published, at most this often. */
export const RUN_PROGRESS_INTERVAL_MS = 1000;

/** How long a dropped helper stream is attached again before the run counts as interrupted. */
export const REATTACH_WINDOW_MS = 30_000;
export const REATTACH_BACKOFF_START_MS = 500;
export const REATTACH_BACKOFF_MAX_MS = 5000;

export const RETENTION_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** A scheduled run this late or later is recorded as skipped `missed` instead of run (sync 0002). */
export const CATCH_UP_LIMIT_MS = 12 * 60 * 60 * 1000;

/** The scheduler wakes at least this often, so a wall-clock jump is caught (sync 0002). */
export const SCHEDULER_MAX_SLEEP_MS = 60_000;

/** The deleted paths a `mirror-delete` audit entry lists. */
export const MIRROR_AUDIT_MAX_PATHS = 100;
