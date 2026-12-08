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

/**
 * A finer reason a refusal may carry, for the caller to act on. `source-empty`: a mirror `rsync.start` on an empty
 * source. The target and confirmation reasons are the destructive-operation guards' (platform 0016). `root-dataset`,
 * `name-taken` and `folder-not-empty` are the dataset operations' (devices 0008). `root-mountpoint` (`none` on a pool's
 * root dataset), `mountpoint-not-allowed` (outside the Mountpoints rule) and `property-not-applicable` (a property
 * the target's type doesn't have, or a compression algorithm not offered) are the property operations' (devices 0009).
 * `not-a-zvol`, `invalid-size` (not a whole MiB of at least 1 MiB), `same-size` and `not-a-shrink` (a confirmation
 * asked for a grow) are the zvol operations' (devices 0010). `unsupported-layout`: `pool.attachMirrorDisk` on a pool
 * that isn't Single, or `pool.replaceMirrorDisk` on one that isn't a two-way Mirror. `pool-read-only`: an operation
 * that writes to a pool, on a pool imported read-only (devices 0012). Add a pool's (platform 0017): `not-stored`, a
 * disk that isn't a stored Disk; `wrong-table`, no GPT; `whole-disk-pool`; `space-not-free`, a start that isn't a free
 * space's or a size that doesn't fit it; `space-too-small`, under 64 MiB or not whole MiB; `partition-not-free`, a
 * Partition that holds anything but what the operation takes.
 */
export const helperErrorReasons = [
  "source-empty",
  "root-dataset",
  "name-taken",
  "folder-not-empty",
  "root-mountpoint",
  "mountpoint-not-allowed",
  "property-not-applicable",
  "not-a-zvol",
  "invalid-size",
  "same-size",
  "not-a-shrink",
  "target-in-use",
  "target-system",
  "confirmation-required",
  "confirmation-mismatch",
  "confirmation-expired",
  "confirmation-stale",
  "unsupported-layout",
  "pool-read-only",
  "not-stored",
  "wrong-table",
  "whole-disk-pool",
  "space-not-free",
  "space-too-small",
  "partition-not-free",
] as const;

export const helperErrorReasonSchema = z.enum(helperErrorReasons);

export type HelperErrorReason = z.infer<typeof helperErrorReasonSchema>;

export const helperErrorSchema = z.strictObject({
  code: helperErrorCodeSchema,
  message: z.string(),
});

export type HelperErrorBody = z.infer<typeof helperErrorSchema>;
