import type { DiskProblemCode } from "@notlost/contracts";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { DiskError } from "./types.ts";

/** The problems that are saved with a Disk or a Pool; the others are worked out from what the poller sees. */
const persistedCodes: ReadonlySet<string> = new Set<DiskProblemCode>([
  "not-ready",
  "pool-in-use-elsewhere",
  "export-failed",
  "locked",
  "unsupported-layout",
  "pool-degraded",
  "pool-incomplete",
  "stale-mirror-disk",
  "unknown-member",
  "failed",
  "not-found",
  "may-be-spinning",
]);

/** The problems about the pool, saved on the Pool (devices 0006); the others are the Disk's. */
const poolCodes: ReadonlySet<string> = new Set<DiskProblemCode>([
  "pool-in-use-elsewhere",
  "export-failed",
  "locked",
  "unsupported-layout",
  "pool-degraded",
  "pool-incomplete",
  "stale-mirror-disk",
  "unknown-member",
]);

/** The Pool's problems that keep it from being used until a wake checks it again (devices 0006, 0007). */
const blockingCodes: ReadonlySet<string> = new Set<DiskProblemCode>([
  "unsupported-layout",
  "pool-incomplete",
  "stale-mirror-disk",
  "unknown-member",
]);

export function isPersistedProblem(code: string): code is DiskProblemCode {
  return persistedCodes.has(code);
}

/** Whether the problem belongs on the Pool rather than on its Disks. `failed` goes on whichever the operation acted on. */
export function isPoolProblem(code: string): boolean {
  return poolCodes.has(code);
}

/** Whether a Pool with this problem is never used as it is, even when imported outside NotLost: a wake checks it again. */
export function isBlockingPoolProblem(code: string | null): boolean {
  return code !== null && blockingCodes.has(code);
}

/**
 * Whether the helper ran the host command before it failed: `CommandFailed` and `TimedOut`, as for a dataset's
 * destroy (devices 0008). Every other error is a refusal before any command, which writes no audit entry.
 */
export function commandRan(error: unknown): error is HelperError {
  return error instanceof HelperError && (error.code === "CommandFailed" || error.code === "TimedOut");
}

/** Everything that goes wrong in an operation reaches its caller and the state as a `DiskError`. */
export function toDiskError(error: unknown): DiskError {
  if (error instanceof DiskError) return error;
  if (error instanceof HelperUnavailable) return new DiskError("helper-unavailable", "The helper cannot be reached.", { cause: error });
  if (error instanceof HelperError && error.code === "PoolInUseElsewhere") {
    return new DiskError("pool-in-use-elsewhere", error.message, { cause: error });
  }
  // The helper checks again that the Pool is not open read-only (devices 0012).
  if (error instanceof HelperError && error.reason === "pool-read-only") return new DiskError("read-only", error.message, { cause: error });
  const message = error instanceof Error ? error.message : String(error);
  return new DiskError("failed", message, { cause: error });
}
