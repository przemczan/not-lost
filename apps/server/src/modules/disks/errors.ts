import type { DiskProblemCode } from "@notlost/contracts";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { DiskError } from "./types.ts";

/** The problems that are saved with the disk; the others are worked out from what the poller sees. */
const persistedCodes: ReadonlySet<string> = new Set<DiskProblemCode>([
  "not-ready",
  "pool-in-use-elsewhere",
  "export-failed",
  "locked",
  "failed",
  "not-found",
  "may-be-spinning",
]);

export function isPersistedProblem(code: string): code is DiskProblemCode {
  return persistedCodes.has(code);
}

/** Everything that goes wrong in an operation reaches its caller and the disk's state as a `DiskError`. */
export function toDiskError(error: unknown): DiskError {
  if (error instanceof DiskError) return error;
  if (error instanceof HelperUnavailable) return new DiskError("helper-unavailable", "The helper cannot be reached.", { cause: error });
  if (error instanceof HelperError && error.code === "PoolInUseElsewhere") {
    return new DiskError("pool-in-use-elsewhere", error.message, { cause: error });
  }
  const message = error instanceof Error ? error.message : String(error);
  return new DiskError("failed", message, { cause: error });
}
