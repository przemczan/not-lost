import type { ZfsFailureReason } from "../../errors.ts";

/** Maps the stderr of a failed `zpool` or `zfs` command to a reason. The message shown stays ZFS's own. */
export function classifyZfsFailure(stderr: string): ZfsFailureReason {
  if (/in use from another system|last accessed by another system/i.test(stderr)) return "in-use-elsewhere";
  if (/dependent clones|snapshot is cloned/i.test(stderr)) return "dependent-clones";
  if (/tag already exists/i.test(stderr)) return "held";
  if (/no such tag/i.test(stderr)) return "no-such-hold";
  if (/already exists/i.test(stderr)) return "exists";
  if (/is busy|currently resilvering/i.test(stderr)) return "busy";
  if (/pool is read-only|read-only file ?system/i.test(stderr)) return "read-only";
  if (/does not exist|no such pool|no datasets available|could not (?:be )?find/i.test(stderr)) return "not-found";
  return "unknown";
}

/** The message of a failure: ZFS's whole stderr, trimmed. */
export function zfsFailureMessage(stderr: string): string {
  return stderr.trim() || "zfs failed without a message";
}
