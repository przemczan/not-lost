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
  "failed",
  "not-found",
  "may-be-spinning",
]);

/** The problems about the pool, saved on the Pool (devices 0006); the others are the Disk's. */
const poolCodes: ReadonlySet<string> = new Set<DiskProblemCode>(["pool-in-use-elsewhere", "export-failed", "locked", "unsupported-layout"]);

export function isPersistedProblem(code: string): code is DiskProblemCode {
  return persistedCodes.has(code);
}

/** Whether the problem belongs on the Pool rather than on its Disks. `failed` goes on whichever the operation acted on. */
export function isPoolProblem(code: string): boolean {
  return poolCodes.has(code);
}

/** Everything that goes wrong in an operation reaches its caller and the state as a `DiskError`. */
export function toDiskError(error: unknown): DiskError {
  if (error instanceof DiskError) return error;
  if (error instanceof HelperUnavailable) return new DiskError("helper-unavailable", "The helper cannot be reached.", { cause: error });
  if (error instanceof HelperError && error.code === "PoolInUseElsewhere") {
    return new DiskError("pool-in-use-elsewhere", error.message, { cause: error });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new DiskError("failed", message, { cause: error });
}
