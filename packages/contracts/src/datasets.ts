import { z } from "zod";
import { confirmationArgument } from "./helper/confirmation.ts";
import { datasetNameSchema } from "./helper/names.ts";

/**
 * Why a dataset change was refused (devices 0008). `asleep`: the Pool isn't imported. `run-active`: a run uses the
 * Pool. `browse-open`: the Pool is browsed and the request didn't end browsing. `busy`: the helper found the Pool in
 * use. `name-taken`, `folder-not-empty`, `not-found` and `root-dataset` as their names say; `invalid-name`: a name
 * outside the Pool or below itself. The target and confirmation reasons are platform 0016's. `zfs-failed`: the host
 * refused the command, with its message.
 */
export const datasetErrorCodes = [
  "asleep",
  "run-active",
  "browse-open",
  "busy",
  "name-taken",
  "folder-not-empty",
  "not-found",
  "root-dataset",
  "invalid-name",
  "target-in-use",
  "target-system",
  "confirmation-required",
  "confirmation-mismatch",
  "confirmation-expired",
  "confirmation-stale",
  "zfs-failed",
] as const;
export const datasetErrorCodeSchema = z.enum(datasetErrorCodes);
export type DatasetErrorCode = z.infer<typeof datasetErrorCodeSchema>;

/** A new filesystem dataset, by its full name; every property is inherited. */
export const createDatasetBodySchema = z.strictObject({ name: datasetNameSchema });
export type CreateDatasetBody = z.infer<typeof createDatasetBodySchema>;

/** `POST /api/pools/:poolId/datasets`: 204; 409 `asleep`, `busy`, `name-taken`, `folder-not-empty`; 404 `not-found`. */
export const createDatasetRoute = { method: "POST", path: "/api/pools/:poolId/datasets", body: createDatasetBodySchema } as const;

/** `newName` is a full name in the same Pool. `endBrowsing` ends the Pool's browse session first. */
export const renameDatasetBodySchema = z.strictObject({
  dataset: datasetNameSchema,
  newName: datasetNameSchema,
  endBrowsing: z.boolean().optional(),
});
export type RenameDatasetBody = z.infer<typeof renameDatasetBodySchema>;

/**
 * `POST /api/pools/:poolId/datasets/rename`: 204; 409 `asleep`, `run-active`, `browse-open`, `busy`, `name-taken`,
 * `folder-not-empty`, `root-dataset`, `invalid-name`, `target-in-use`; 404 `not-found`; 502 `zfs-failed`. Moves the
 * retention policies of the dataset and those below it to the new path; sync jobs keep their folder.
 */
export const renameDatasetRoute = {
  method: "POST",
  path: "/api/pools/:poolId/datasets/rename",
  body: renameDatasetBodySchema,
} as const;

export const destroyDatasetBodySchema = z.strictObject({
  dataset: datasetNameSchema,
  confirmation: confirmationArgument,
  endBrowsing: z.boolean().optional(),
});
export type DestroyDatasetBody = z.infer<typeof destroyDatasetBodySchema>;

/**
 * `POST /api/pools/:poolId/datasets/destroy`: 204; 409 as rename, and the confirmation reasons; 502 `zfs-failed`.
 * Deletes the retention policies of the dataset and those below it, and writes a `dataset-destroy` audit entry
 * whenever the command ran.
 */
export const destroyDatasetRoute = {
  method: "POST",
  path: "/api/pools/:poolId/datasets/destroy",
  body: destroyDatasetBodySchema,
} as const;
