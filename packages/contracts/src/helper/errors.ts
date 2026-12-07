import { z } from "zod";

export const helperErrorCodes = [
  "UnknownOperation",
  "InvalidArguments",
  "NotFound",
  "NotAllowed",
  "Busy",
  "PoolInUseElsewhere",
  "CommandFailed",
  "TimedOut",
  "Cancelled",
  "SecretKeyUnavailable",
  "Internal",
] as const;

export const helperErrorCodeSchema = z.enum(helperErrorCodes);

export type HelperErrorCode = z.infer<typeof helperErrorCodeSchema>;

/** A finer reason a refusal may carry, for the caller to act on. `source-empty`: a mirror `rsync.start` on an empty source. */
export const helperErrorReasons = ["source-empty"] as const;

export const helperErrorReasonSchema = z.enum(helperErrorReasons);

export type HelperErrorReason = z.infer<typeof helperErrorReasonSchema>;

export const helperErrorSchema = z.strictObject({
  code: helperErrorCodeSchema,
  message: z.string(),
});

export type HelperErrorBody = z.infer<typeof helperErrorSchema>;
