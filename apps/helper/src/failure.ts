import {
  CommandCancelled,
  CommandFailed,
  CommandNotFound,
  CommandTimedOut,
  DiskPreparationFailed,
  InvalidBlockDevice,
  InvalidDatasetProperty,
  InvalidDatasetTarget,
  InvalidPoolName,
  InvalidZvolSize,
  PoolInUseElsewhere,
  SmbOperationFailed,
  UsbDeviceAbsent,
  UsbStateNotReached,
  ZfsOperationFailed,
} from "@notlost/host";
import { SecretDecryptionError, SecretKeyUnavailableError } from "@notlost/core";
import { datasetPropertyNameSchema, type DatasetPropertyName, type HelperErrorCode, type HelperErrorReason } from "@notlost/contracts";
import { ZodError } from "zod";

/** An error the helper answers with an `error` line. Its message is safe to send: never a secret. */
export class HelperFailure extends Error {
  override name = "HelperFailure";
  readonly code: HelperErrorCode;
  readonly reason: HelperErrorReason | undefined;
  /** The property a property operation refused, so the caller can show the refusal on its field. */
  readonly property: DatasetPropertyName | undefined;

  constructor(
    code: HelperErrorCode,
    message: string,
    options?: ErrorOptions & { reason?: HelperErrorReason; property?: DatasetPropertyName },
  ) {
    super(message, options);
    this.code = code;
    this.reason = options?.reason;
    this.property = options?.property;
  }
}

export const invalidArguments = (message: string): HelperFailure => new HelperFailure("InvalidArguments", message);
export const notFound = (message: string): HelperFailure => new HelperFailure("NotFound", message);
export const notAllowed = (message: string, reason?: HelperErrorReason, property?: DatasetPropertyName): HelperFailure =>
  new HelperFailure("NotAllowed", message, {
    ...(reason === undefined ? {} : { reason }),
    ...(property === undefined ? {} : { property }),
  });
export const busy = (message: string): HelperFailure => new HelperFailure("Busy", message);

/**
 * Runs `work`, naming `property` on what it throws, so the caller shows a refusal or a host failure on that property's
 * field. One that names a property already keeps it; an `Internal` one is left as it is, to be logged by its own name.
 */
export async function aboutProperty<T>(property: DatasetPropertyName | undefined, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (property === undefined) throw error;
    const failure = toHelperFailure(error);
    if (failure.property !== undefined || failure.code === "Internal") throw error;
    throw new HelperFailure(failure.code, failure.message, {
      cause: error,
      ...(failure.reason === undefined ? {} : { reason: failure.reason }),
      property,
    });
  }
}

/** Refusals are the caller's fault or a rule at work; everything else is a failure of the helper or the host. */
const REFUSAL_CODES: ReadonlySet<HelperErrorCode> = new Set<HelperErrorCode>([
  "UnknownOperation",
  "InvalidArguments",
  "NotFound",
  "NotAllowed",
  "Busy",
  "PoolInUseElsewhere",
]);

export const isRefusal = (code: HelperErrorCode): boolean => REFUSAL_CODES.has(code);

const ZFS_REASON_CODES: Partial<Record<ZfsOperationFailed["reason"], HelperErrorCode>> = {
  busy: "Busy",
  "not-found": "NotFound",
};

/**
 * Maps whatever a handler threw onto a protocol error. Host errors keep their message (it never holds a
 * secret, see the host README); anything unexpected becomes `Internal` without its text.
 */
export function toHelperFailure(error: unknown): HelperFailure {
  if (error instanceof HelperFailure) return error;
  if (error instanceof ZodError) return invalidArguments("The arguments are not valid.");
  if (error instanceof PoolInUseElsewhere) return new HelperFailure("PoolInUseElsewhere", error.message);
  // The helper refuses a pool imported read-only first, so this is the port's own line of defence.
  if (error instanceof ZfsOperationFailed && error.reason === "read-only") return notAllowed(error.message, "pool-read-only");
  if (error instanceof ZfsOperationFailed) return new HelperFailure(ZFS_REASON_CODES[error.reason] ?? "CommandFailed", error.message);
  if (error instanceof UsbDeviceAbsent) return notFound(error.message);
  if (error instanceof InvalidBlockDevice) return invalidArguments(error.message);
  // The helper checks the target's type and the size first, so these are the port's own line of defence.
  if (error instanceof InvalidDatasetTarget || error instanceof InvalidZvolSize || error instanceof InvalidPoolName) {
    return invalidArguments(error.message);
  }
  // The helper checks the partitions and the disk's emptiness first, so these are the port's own line of defence.
  if (error instanceof DiskPreparationFailed) {
    if (error.reason === "invalid-partitions") return invalidArguments(error.message);
    if (error.reason === "not-empty") return notAllowed(error.message, "target-in-use");
    if (error.reason === "not-found") return notFound(error.message);
    return new HelperFailure("CommandFailed", error.message);
  }
  // The helper checks each property against the target first, so this is the port's own line of defence.
  if (error instanceof InvalidDatasetProperty) {
    const property = datasetPropertyNameSchema.safeParse(error.property);
    return notAllowed(error.message, "property-not-applicable", property.success ? property.data : undefined);
  }
  if (error instanceof UsbStateNotReached) return new HelperFailure("CommandFailed", error.message);
  if (error instanceof SmbOperationFailed) {
    const code: HelperErrorCode =
      error.reason === "not-mounted" ? "NotFound" : error.reason === "already-mounted" ? "Busy" : "CommandFailed";
    return new HelperFailure(code, error.message);
  }
  if (error instanceof CommandTimedOut) return new HelperFailure("TimedOut", error.message);
  if (error instanceof CommandCancelled) return new HelperFailure("Cancelled", error.message);
  if (error instanceof CommandFailed || error instanceof CommandNotFound) return new HelperFailure("CommandFailed", error.message);
  if (error instanceof SecretKeyUnavailableError) return new HelperFailure("SecretKeyUnavailable", "The secrets key is not available.");
  if (error instanceof SecretDecryptionError) return new HelperFailure("SecretKeyUnavailable", "The stored secret cannot be decrypted.");
  return new HelperFailure("Internal", "The helper failed unexpectedly.");
}
