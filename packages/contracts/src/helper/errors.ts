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

export const helperErrorSchema = z.strictObject({
  code: helperErrorCodeSchema,
  message: z.string(),
});

export type HelperErrorBody = z.infer<typeof helperErrorSchema>;
