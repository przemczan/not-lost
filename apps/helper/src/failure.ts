import {
  CommandCancelled,
  CommandFailed,
  CommandNotFound,
  CommandTimedOut,
  InvalidBlockDevice,
  PoolInUseElsewhere,
  SmbOperationFailed,
  UsbDeviceAbsent,
  UsbStateNotReached,
  ZfsOperationFailed,
} from "@notlost/host";
import { SecretDecryptionError, SecretKeyUnavailableError } from "@notlost/core";
import type { HelperErrorCode, HelperErrorReason } from "@notlost/contracts";
import { ZodError } from "zod";

/** An error the helper answers with an `error` line. Its message is safe to send: never a secret. */
export class HelperFailure extends Error {
  override name = "HelperFailure";
  readonly code: HelperErrorCode;
  readonly reason: HelperErrorReason | undefined;

  constructor(code: HelperErrorCode, message: string, options?: ErrorOptions & { reason?: HelperErrorReason }) {
    super(message, options);
    this.code = code;
    this.reason = options?.reason;
  }
}

export const invalidArguments = (message: string): HelperFailure => new HelperFailure("InvalidArguments", message);
export const notFound = (message: string): HelperFailure => new HelperFailure("NotFound", message);
export const notAllowed = (message: string, reason?: HelperErrorReason): HelperFailure =>
  new HelperFailure("NotAllowed", message, reason === undefined ? undefined : { reason });
export const busy = (message: string): HelperFailure => new HelperFailure("Busy", message);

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
  if (error instanceof ZfsOperationFailed) return new HelperFailure(ZFS_REASON_CODES[error.reason] ?? "CommandFailed", error.message);
  if (error instanceof UsbDeviceAbsent) return notFound(error.message);
  if (error instanceof InvalidBlockDevice) return invalidArguments(error.message);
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
