import type { DatasetErrorCode, HelperErrorReason } from "@notlost/contracts";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { DiskError } from "../disks/index.ts";
import { isPoolGone } from "../snapshots/errors.ts";
import { DatasetError } from "./types.ts";

/** The helper's refusal reasons that are dataset codes as they are (devices 0008, 0009, platform 0016). */
const reasonCodes: ReadonlySet<string> = new Set<HelperErrorReason & DatasetErrorCode>([
  "root-dataset",
  "name-taken",
  "folder-not-empty",
  "root-mountpoint",
  "mountpoint-not-allowed",
  "property-not-applicable",
  "target-in-use",
  "target-system",
  "confirmation-required",
  "confirmation-mismatch",
  "confirmation-expired",
  "confirmation-stale",
]);

const isReasonCode = (reason: string | undefined): reason is HelperErrorReason & DatasetErrorCode =>
  reason !== undefined && reasonCodes.has(reason);

/**
 * Whether the helper ran a destroy's command before it failed: `CommandFailed` and `TimedOut` (devices 0008). Every
 * other error is a refusal before any command, which writes no audit entry.
 */
export function commandRan(error: unknown): error is HelperError {
  return error instanceof HelperError && (error.code === "CommandFailed" || error.code === "TimedOut");
}

/**
 * Everything a dataset change throws reaches its route as a `DatasetError`; an unexpected error stays as it is (500).
 * `pool` is the Pool's name once known, to tell a Pool gone from under the request.
 */
export function toDatasetError(error: unknown, pool: string | null): unknown {
  if (error instanceof DatasetError) return error;
  if (error instanceof DiskError) {
    if (error.code === "unknown-pool") return new DatasetError("not-found", "There is no such pool.", { cause: error });
    if (error.code === "run-active" || error.code === "browse-open" || error.code === "read-only") {
      return new DatasetError(error.code, error.message, { cause: error });
    }
    if (error.code === "helper-unavailable") return new DatasetError("helper-unavailable", error.message, { cause: error });
    // `asleep`, or `not-found` from the Pool: a Disk is unplugged, so the Pool is out of reach as when asleep.
    return new DatasetError("asleep", error.code === "asleep" ? error.message : "The pool is not imported.", { cause: error });
  }
  if (error instanceof HelperUnavailable) return new DatasetError("helper-unavailable", "The helper cannot be reached.", { cause: error });
  if (error instanceof HelperError) return fromHelper(error, pool);
  return error;
}

function fromHelper(error: HelperError, pool: string | null): DatasetError {
  if (pool !== null && isPoolGone(error, pool)) return new DatasetError("asleep", "The pool is not imported.", { cause: error });
  // Whatever the code, a refusal or failure about one property names it, so the drawer shows it on its field.
  const options = { cause: error, property: error.property };
  switch (error.code) {
    case "NotAllowed":
      // The helper checks again that the Pool is not open read-only (devices 0012).
      if (error.reason === "pool-read-only") return new DatasetError("read-only", error.message, options);
      // Without a reason: a Pool the helper doesn't take as a known disk's, or a system pool.
      return new DatasetError(isReasonCode(error.reason) ? error.reason : "target-system", error.message, options);
    case "NotFound":
      return new DatasetError("not-found", error.message, options);
    case "Busy":
      return new DatasetError("busy", error.message, options);
    case "InvalidArguments":
      return new DatasetError("invalid-name", error.message, options);
    default:
      // The host refused or failed the command: its message is what the user needs.
      return new DatasetError("zfs-failed", error.message, options);
  }
}
