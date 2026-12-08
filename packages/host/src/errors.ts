/** Base of every error the host ports raise, so callers can tell them from bugs. */
export class HostError extends Error {
  override name = "HostError";
}

/** The command runner could not start the program (no such binary on the fixed PATH). */
export class CommandNotFound extends HostError {
  override name = "CommandNotFound";
  readonly command: string;

  constructor(command: string, options?: ErrorOptions) {
    super(`Command not found: ${command}`, options);
    this.command = command;
  }
}

/** A command ended with a non-zero exit code. The argv never holds a secret, so it is safe in the message. */
export class CommandFailed extends HostError {
  override name = "CommandFailed";
  readonly argv: readonly string[];
  readonly exitCode: number;
  readonly stderr: string;

  constructor(argv: readonly string[], exitCode: number, stderr: string) {
    super(`${argv.join(" ")} exited with ${exitCode}: ${stderr.trim()}`);
    this.argv = argv;
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

export class CommandTimedOut extends HostError {
  override name = "CommandTimedOut";
  readonly argv: readonly string[];
  readonly timeoutMs: number;

  constructor(argv: readonly string[], timeoutMs: number) {
    super(`${argv.join(" ")} did not finish within ${timeoutMs} ms`);
    this.argv = argv;
    this.timeoutMs = timeoutMs;
  }
}

export class CommandCancelled extends HostError {
  override name = "CommandCancelled";
  readonly argv: readonly string[];

  constructor(argv: readonly string[]) {
    super(`${argv.join(" ")} was cancelled`);
    this.argv = argv;
  }
}

export class UsbDeviceAbsent extends HostError {
  override name = "UsbDeviceAbsent";
  readonly busId: string;

  constructor(busId: string) {
    super(`USB device ${busId} is not present`);
    this.busId = busId;
  }
}

/**
 * A block device was named in a form the operation does not take, such as a path where a whole disk's kernel name is
 * expected, or a kernel name where a stable `/dev/disk/by-…` path is. Thrown before anything is run.
 */
export class InvalidBlockDevice extends HostError {
  override name = "InvalidBlockDevice";
  readonly blockDevice: string;

  constructor(blockDevice: string, expected = "a disk's kernel name") {
    super(`${JSON.stringify(blockDevice)} is not ${expected}`);
    this.blockDevice = blockDevice;
  }
}

/** A dataset operation was given a target it never takes, such as a pool's root dataset to destroy. Thrown before anything is run. */
export class InvalidDatasetTarget extends HostError {
  override name = "InvalidDatasetTarget";
  readonly dataset: string;

  constructor(dataset: string, reason: string) {
    super(`${JSON.stringify(dataset)} ${reason}`);
    this.dataset = dataset;
  }
}

/** A pool name ZFS doesn't take, or one it keeps for itself (`mirror`, `log`). Thrown before anything is run. */
export class InvalidPoolName extends HostError {
  override name = "InvalidPoolName";
  readonly pool: string;

  constructor(pool: string, reason: string) {
    super(`${JSON.stringify(pool)} is not a pool name: ${reason}`);
    this.pool = pool;
  }
}

/** A zvol size the port never sends: not a whole number of MiB, or below 1 MiB. Thrown before anything is run. */
export class InvalidZvolSize extends HostError {
  override name = "InvalidZvolSize";
  readonly dataset: string;
  readonly sizeBytes: number;

  constructor(dataset: string, sizeBytes: number) {
    super(`${JSON.stringify(dataset)} can't be ${sizeBytes} bytes: a zvol's size is a whole number of MiB, at least 1 MiB`);
    this.dataset = dataset;
    this.sizeBytes = sizeBytes;
  }
}

/**
 * A property change the port never makes: a property that doesn't apply to the target's type (a quota on a Zvol), or
 * a value it never sends (`legacy`, a relative mountpoint). Thrown before anything is run.
 */
export class InvalidDatasetProperty extends HostError {
  override name = "InvalidDatasetProperty";
  readonly dataset: string;
  readonly property: string;

  constructor(dataset: string, property: string, reason: string) {
    super(`${property} on ${JSON.stringify(dataset)} ${reason}`);
    this.dataset = dataset;
    this.property = property;
  }
}

/** A bind or unbind was written but the device did not reach the state asked for. */
export class UsbStateNotReached extends HostError {
  override name = "UsbStateNotReached";
  readonly busId: string;
  readonly expected: "bound" | "unbound";

  constructor(busId: string, expected: "bound" | "unbound") {
    super(`USB device ${busId} is not ${expected} after the change`);
    this.busId = busId;
    this.expected = expected;
  }
}

export type ZfsFailureReason =
  "busy" | "dependent-clones" | "exists" | "held" | "no-such-hold" | "not-found" | "in-use-elsewhere" | "read-only" | "unknown";

/** A `zpool` or `zfs` command failed. `message` is ZFS's own text, shown to the user per snapshot. */
export class ZfsOperationFailed extends HostError {
  override name = "ZfsOperationFailed";
  readonly reason: ZfsFailureReason;

  constructor(reason: ZfsFailureReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.reason = reason;
  }
}

/** The pool was last used by another system; importing needs an explicit, confirmed force (devices 0003). */
export class PoolInUseElsewhere extends ZfsOperationFailed {
  override name = "PoolInUseElsewhere";

  constructor(message: string, options?: ErrorOptions) {
    super("in-use-elsewhere", message, options);
  }
}

export type SmbFailureReason = "authentication-failed" | "unreachable" | "not-mounted" | "already-mounted" | "mount-failed";

export class SmbOperationFailed extends HostError {
  override name = "SmbOperationFailed";
  readonly reason: SmbFailureReason;

  constructor(reason: SmbFailureReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.reason = reason;
  }
}

export type DiskPreparationFailureReason =
  /** The disk has a partition table, a partition or a signature, so a new table is not written over it. */
  | "not-empty"
  /** The partitions asked for are not 1 to 16 whole-MiB sizes with only the last `"rest"`, or do not fit the disk. */
  | "invalid-partitions"
  /** A wipe ran, but the disk still shows a partition or a signature. */
  | "wipe-incomplete"
  /** A Partition was added, but a Partition that was there changed, or the new one isn't there as asked (platform 0017). */
  | "layout-changed"
  /** No such block device. */
  | "not-found"
  /** A command failed, or answered something the adapter cannot read. */
  | "command-failed";

/** Reading, wiping or partitioning a disk failed (platform 0015). */
export class DiskPreparationFailed extends HostError {
  override name = "DiskPreparationFailed";
  readonly disk: string;
  readonly reason: DiskPreparationFailureReason;

  constructor(disk: string, reason: DiskPreparationFailureReason, message: string, options?: ErrorOptions) {
    super(message, options);
    this.disk = disk;
    this.reason = reason;
  }
}
