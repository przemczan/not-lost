import { CommandFailed, PoolInUseElsewhere, ZfsOperationFailed } from "../errors.ts";
import type { BlockDeviceLocations } from "./blockDevices.ts";
import { classifyZfsFailure, zfsFailureMessage } from "./parse/zfsErrors.ts";
import { runChecked, type CommandRunner } from "./runner.ts";
import { ZFS_QUICK_TIMEOUT_MS } from "./timeouts.ts";

/** What `ZfsFileSystem` and `RealZfsPort` are built from; `createRealHost` gives both the same runner. */
export interface ZfsHostOptions {
  readonly runner: CommandRunner;
  /** Passed to `zpool import` as `-d`. Empty (the default) scans the system's own device directories. File-backed test pools need it. */
  readonly deviceDirectories?: readonly string[];
  /** Where vdev names are resolved to disks. Tests point it at a temporary tree. */
  readonly blockDevices?: BlockDeviceLocations;
}

export function toZfsError(error: unknown): unknown {
  if (!(error instanceof CommandFailed)) return error;
  const message = zfsFailureMessage(error.stderr);
  const reason = classifyZfsFailure(error.stderr);
  return reason === "in-use-elsewhere"
    ? new PoolInUseElsewhere(message, { cause: error })
    : new ZfsOperationFailed(reason, message, { cause: error });
}

/** Runs one `zpool` or `zfs` command and answers its stdout, turning a failure into the ZFS errors. */
export async function executeZfs(runner: CommandRunner, argv: readonly string[], timeoutMs = ZFS_QUICK_TIMEOUT_MS): Promise<string> {
  try {
    return (await runChecked(runner, argv, { timeoutMs })).stdout;
  } catch (error) {
    throw toZfsError(error);
  }
}
