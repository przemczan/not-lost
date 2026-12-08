import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { DiskError } from "../disks/index.ts";
import { SnapshotError } from "./types.ts";

/**
 * The pool went away between `requirePoolAwake` and the helper call: the helper's own check ("Pool X is not imported."),
 * or ZFS's answer for the pool itself. A missing snapshot of an imported pool is not this.
 */
export function isPoolGone(error: unknown, pool: string): boolean {
  if (!(error instanceof HelperError)) return false;
  const { message } = error;
  if (error.code === "NotFound" && message.startsWith(`Pool ${pool} is not imported.`)) return true;
  return message.includes("no such pool") || message.includes(`cannot open '${pool}': dataset does not exist`);
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Everything a manual action throws reaches its route as a `SnapshotError`; an unexpected error stays as it is (500). */
export function toSnapshotError(error: unknown, pool: string | null): unknown {
  if (error instanceof SnapshotError) return error;
  if (error instanceof DiskError) {
    if (error.code === "unknown-pool") return new SnapshotError("not-found", "There is no such pool.", { cause: error });
    if (error.code === "unknown-disk") return new SnapshotError("not-found", "There is no such disk.", { cause: error });
    // `not-found` from the Pool means a Disk is unplugged, not unknown: the pool is out of reach, as when asleep.
    if (error.code === "not-found") return new SnapshotError("asleep", error.message, { cause: error });
    return new SnapshotError(error.code, error.message, { cause: error });
  }
  if (error instanceof HelperUnavailable) return new SnapshotError("helper-unavailable", "The helper cannot be reached.", { cause: error });
  if (error instanceof HelperError) {
    if (pool !== null && isPoolGone(error, pool)) return new SnapshotError("asleep", "The disk is asleep.", { cause: error });
    // The helper checks again that the Pool is not open read-only (devices 0012).
    if (error.reason === "pool-read-only") return new SnapshotError("read-only", error.message, { cause: error });
    if (error.code === "Busy")
      return new SnapshotError("disk-busy", "The disk is busy with another operation. Try again shortly.", { cause: error });
    return new SnapshotError("zfs-failed", error.message, { cause: error });
  }
  return error;
}
