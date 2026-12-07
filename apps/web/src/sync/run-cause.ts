import type { RunErrorCode, RunSummary } from "@notlost/contracts";

/** Failures a disk problem caused: the disk's page says what to do (such as Import anyway). */
const diskErrorCodes: ReadonlySet<RunErrorCode> = new Set(["wake-failed", "locked"]);

/** Whether a disk problem made the run fail, so its notice links to the disk. */
export function isCausedByDisk(run: Pick<RunSummary, "status" | "error">): boolean {
  return run.status === "failed" && run.error !== null && diskErrorCodes.has(run.error.code);
}
