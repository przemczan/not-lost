import { z } from "zod";
import { confirmationArgument } from "./helper/confirmation.ts";
import { datasetNameSchema, zvolSizeBytesSchema } from "./helper/names.ts";

/**
 * Why a zvol change was refused (devices 0010). `asleep`: the Pool isn't imported. `read-only`: the Pool is open
 * read-only (devices 0012). `run-active`: a run uses the Pool.
 * `browse-open`: the Pool is browsed and the request didn't end browsing. `busy`: the helper found the Pool in use.
 * `name-taken` and `not-found` as their names say; `not-a-zvol`: the target is a filesystem. `invalid-size`: not a
 * whole number of MiB of at least 1 MiB. `same-size`: a resize to the size it has. The target and confirmation reasons
 * are platform 0016's. `zfs-failed`: the host refused the command, with its message (such as out of space).
 */
export const zvolErrorCodes = [
  "asleep",
  "read-only",
  "run-active",
  "browse-open",
  "busy",
  "name-taken",
  "not-found",
  "not-a-zvol",
  "invalid-size",
  "same-size",
  "target-in-use",
  "target-system",
  "confirmation-required",
  "confirmation-mismatch",
  "confirmation-expired",
  "confirmation-stale",
  "zfs-failed",
] as const;
export const zvolErrorCodeSchema = z.enum(zvolErrorCodes);
export type ZvolErrorCode = z.infer<typeof zvolErrorCodeSchema>;

/** A new zvol by its full name, inside one of the Pool's filesystems; `sparse` makes it thin (`zfs create -s`). */
export const createZvolBodySchema = z.strictObject({ name: datasetNameSchema, sizeBytes: zvolSizeBytesSchema, sparse: z.boolean() });
export type CreateZvolBody = z.infer<typeof createZvolBodySchema>;

/**
 * `POST /api/pools/:poolId/zvols`: 204; 409 `asleep`, `name-taken`, `invalid-size`; 404 `not-found` (no such
 * filesystem to hold it); 502 `zfs-failed`. No run or browse check, and no audit entry.
 */
export const createZvolRoute = { method: "POST", path: "/api/pools/:poolId/zvols", body: createZvolBodySchema } as const;

/** `confirmation` is required for a shrink only. `endBrowsing` ends the Pool's browse session first. */
export const resizeZvolBodySchema = z.strictObject({
  zvol: datasetNameSchema,
  sizeBytes: zvolSizeBytesSchema,
  confirmation: confirmationArgument.optional(),
  endBrowsing: z.boolean().optional(),
});
export type ResizeZvolBody = z.infer<typeof resizeZvolBodySchema>;

/**
 * `POST /api/pools/:poolId/zvols/resize`: 204; 409 `asleep`, `busy`, `not-a-zvol`, `invalid-size`, `same-size`,
 * `target-in-use`, `target-system`, and for a shrink `run-active`, `browse-open` and the confirmation reasons; 404
 * `not-found`; 502 `zfs-failed`. A shrink the helper ran writes a `zvol-shrink` audit entry.
 */
export const resizeZvolRoute = { method: "POST", path: "/api/pools/:poolId/zvols/resize", body: resizeZvolBodySchema } as const;

export const destroyZvolBodySchema = z.strictObject({
  zvol: datasetNameSchema,
  confirmation: confirmationArgument,
  endBrowsing: z.boolean().optional(),
});
export type DestroyZvolBody = z.infer<typeof destroyZvolBodySchema>;

/**
 * `POST /api/pools/:poolId/zvols/destroy`: 204; 409 `asleep`, `run-active`, `browse-open`, `busy`, `not-a-zvol`,
 * `target-in-use`, `target-system` and the confirmation reasons; 404 `not-found`; 502 `zfs-failed`. Deletes the
 * zvol's retention policy, and writes a `zvol-destroy` audit entry whenever the command ran.
 */
export const destroyZvolRoute = { method: "POST", path: "/api/pools/:poolId/zvols/destroy", body: destroyZvolBodySchema } as const;
