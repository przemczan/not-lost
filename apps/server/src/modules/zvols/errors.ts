import type { HelperErrorReason, ZvolErrorCode } from "@notlost/contracts";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { DiskError } from "../disks/index.ts";
import { isPoolGone } from "../snapshots/errors.ts";
import { ZvolError } from "./types.ts";

/** The helper's refusal reasons that are zvol codes as they are (devices 0010, platform 0016). */
const reasonCodes: ReadonlySet<string> = new Set<HelperErrorReason & ZvolErrorCode>([
  "name-taken",
  "not-a-zvol",
  "invalid-size",
  "same-size",
  "target-in-use",
  "target-system",
  "confirmation-required",
  "confirmation-mismatch",
  "confirmation-expired",
  "confirmation-stale",
]);

const isReasonCode = (reason: string | undefined): reason is HelperErrorReason & ZvolErrorCode =>
  reason !== undefined && reasonCodes.has(reason);

/**
 * Everything a zvol change throws reaches its route as a `ZvolError`; an unexpected error stays as it is (500).
 * `pool` is the Pool's name once known, to tell a Pool gone from under the request. `invalidArguments` is the code the
 * helper's `InvalidArguments` stands for in this operation: a pool's own name for a create, a filesystem otherwise.
 */
export function toZvolError(error: unknown, pool: string | null, invalidArguments: ZvolErrorCode): unknown {
  if (error instanceof ZvolError) return error;
  if (error instanceof DiskError) {
    if (error.code === "unknown-pool") return new ZvolError("not-found", "There is no such pool.", { cause: error });
    if (error.code === "run-active" || error.code === "browse-open" || error.code === "read-only") {
      return new ZvolError(error.code, error.message, { cause: error });
    }
    if (error.code === "helper-unavailable") return new ZvolError("helper-unavailable", error.message, { cause: error });
    // `asleep`, or `not-found` from the Pool: a Disk is unplugged, so the Pool is out of reach as when asleep.
    return new ZvolError("asleep", error.code === "asleep" ? error.message : "The pool is not imported.", { cause: error });
  }
  if (error instanceof HelperUnavailable) return new ZvolError("helper-unavailable", "The helper cannot be reached.", { cause: error });
  if (error instanceof HelperError) return fromHelper(error, pool, invalidArguments);
  return error;
}

function fromHelper(error: HelperError, pool: string | null, invalidArguments: ZvolErrorCode): ZvolError {
  if (pool !== null && isPoolGone(error, pool)) return new ZvolError("asleep", "The pool is not imported.", { cause: error });
  const options = { cause: error };
  switch (error.code) {
    case "NotAllowed":
      // The helper checks again that the Pool is not open read-only (devices 0012).
      if (error.reason === "pool-read-only") return new ZvolError("read-only", error.message, options);
      // Without a reason: a Pool the helper doesn't take as a known disk's, or a system pool.
      return new ZvolError(isReasonCode(error.reason) ? error.reason : "target-system", error.message, options);
    case "NotFound":
      return new ZvolError("not-found", error.message, options);
    case "Busy":
      return new ZvolError("busy", error.message, options);
    case "InvalidArguments":
      return new ZvolError(invalidArguments, error.message, options);
    default:
      // The host refused or failed the command, such as out of space: its message is what the user needs.
      return new ZvolError("zfs-failed", error.message, options);
  }
}
