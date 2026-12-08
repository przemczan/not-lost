import type { BrowseErrorCode } from "@notlost/contracts";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { DiskError } from "../disks/index.ts";
import { isPoolGone } from "../snapshots/errors.ts";
import { BrowseError } from "./types.ts";

export type BrowseErrorStatus = 400 | 404 | 409 | 502 | 503 | 504;

/** The HTTP status of each browse error code (contracts, `browseErrorCodes`). */
export const browseErrorStatus: Record<BrowseErrorCode, BrowseErrorStatus> = {
  "invalid-path": 400,
  "invalid-request": 400,
  "not-found": 404,
  "dataset-not-found": 404,
  "snapshot-not-found": 404,
  asleep: 409,
  waking: 409,
  locked: 409,
  "not-browsable": 409,
  "not-a-directory": 409,
  "not-downloadable": 409,
  "session-ended": 409,
  "host-error": 502,
  "helper-unavailable": 503,
  "timed-out": 504,
};

/** What the request was doing: the same refusal of the helper means a different thing for a listing and a download. */
export type BrowseAction = "list" | "read";

/**
 * The helper's `NotAllowed` refusals of a path, by their message (apps/helper `safeOpen.ts`, `viewResolution.ts`).
 * The helper has one code for all of them, so the message tells them apart.
 */
function notAllowedCode(message: string, action: BrowseAction): BrowseErrorCode {
  if (message.includes("is locked")) return "locked";
  if (/^Dataset \S+ is (a zvol|not mounted)\b/.test(message)) return "not-browsable";
  if (message === "The path is not a plain relative path." || message === "The path is too long.") return "invalid-path";
  if (message === "Not a directory.") return "not-a-directory";
  if (message === "Not a regular file.") return "not-downloadable";
  // A symlink on the path is never followed: for a listing it is no folder, for a download no file.
  if (message === "A symbolic link is never followed.") return action === "list" ? "not-a-directory" : "not-downloadable";
  if (message === "The path leaves the view." || message.endsWith("is not a known disk's.")) return "not-found";
  return "host-error";
}

function helperErrorCode(error: HelperError, action: BrowseAction): BrowseErrorCode {
  switch (error.code) {
    case "NotFound":
      if (/^Dataset \S+ has no snapshot /.test(error.message)) return "snapshot-not-found";
      return /^Dataset \S+ does not exist\.$/.test(error.message) ? "dataset-not-found" : "not-found";
    case "NotAllowed":
      return notAllowedCode(error.message, action);
    case "InvalidArguments":
      return error.message.includes("range") ? "invalid-request" : "invalid-path";
    case "TimedOut":
      return "timed-out";
    default:
      return "host-error";
  }
}

const DEFAULT_MESSAGES: Partial<Record<BrowseErrorCode, string>> = {
  "not-found": "No such file or folder.",
  "dataset-not-found": "The disk has no dataset of that name.",
  "snapshot-not-found": "Neither the dataset nor any dataset below it has a snapshot of that name.",
  "not-a-directory": "This is not a folder.",
  "not-downloadable": "Only a regular file can be downloaded.",
  "timed-out": "The disk did not answer in time.",
};

/**
 * The one mapping of everything a browse call throws onto a `BrowseError`. `pool` is the disk's pool once known, to
 * tell a pool that went away (asleep) from a missing file. An unexpected error stays as it is (500).
 */
export function toBrowseError(error: unknown, pool: string | null, action: BrowseAction): unknown {
  if (error instanceof BrowseError) return error;
  if (error instanceof DiskError) {
    if (error.code === "unknown-pool") return new BrowseError("not-found", "There is no such pool.", { cause: error });
    if (error.code === "unknown-disk") return new BrowseError("not-found", "There is no such disk.", { cause: error });
    // `not-found` from the disk means unplugged: out of reach, as when asleep.
    return new BrowseError("asleep", error.message, { cause: error });
  }
  if (error instanceof HelperUnavailable) return new BrowseError("helper-unavailable", "The helper cannot be reached.", { cause: error });
  if (error instanceof HelperError) {
    if (pool !== null && isPoolGone(error, pool)) return new BrowseError("asleep", "The disk is asleep.", { cause: error });
    const code = helperErrorCode(error, action);
    const message =
      code === "host-error" || code === "locked" || code === "not-browsable" ? error.message : (DEFAULT_MESSAGES[code] ?? error.message);
    return new BrowseError(code, message, { cause: error });
  }
  return error;
}
