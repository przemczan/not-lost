import { z } from "zod";
import { confirmationArgument } from "./helper/confirmation.ts";
import { datasetNameSchema } from "./helper/names.ts";
import { datasetPropertiesSchema, newDatasetPropertiesSchema, someDatasetPropertyChangesSchema } from "./helper/properties.ts";

/**
 * Why a dataset change was refused (devices 0008). `asleep`: the Pool isn't imported. `read-only`: the Pool is open
 * read-only (devices 0012). `run-active`: a run uses the
 * Pool. `browse-open`: the Pool is browsed and the request didn't end browsing. `busy`: the helper found the Pool in
 * use. `name-taken`, `folder-not-empty`, `not-found` and `root-dataset` as their names say; `invalid-name`: a name
 * outside the Pool or below itself. `root-mountpoint`, `mountpoint-not-allowed` and `property-not-applicable` are
 * the property reasons (devices 0009). The target and confirmation reasons are platform 0016's. `zfs-failed`: the host
 * refused the command, with its message.
 */
export const datasetErrorCodes = [
  "asleep",
  "read-only",
  "run-active",
  "browse-open",
  "busy",
  "name-taken",
  "folder-not-empty",
  "not-found",
  "root-dataset",
  "invalid-name",
  "root-mountpoint",
  "mountpoint-not-allowed",
  "property-not-applicable",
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

/** A new filesystem dataset, by its full name, with compression, quota and mountpoint if given; the rest is inherited. */
export const createDatasetBodySchema = z.strictObject({ name: datasetNameSchema, properties: newDatasetPropertiesSchema.optional() });
export type CreateDatasetBody = z.infer<typeof createDatasetBodySchema>;

/**
 * `POST /api/pools/:poolId/datasets`: 204; 409 `asleep`, `busy`, `name-taken`, `folder-not-empty`,
 * `mountpoint-not-allowed`, `property-not-applicable`; 404 `not-found`; 502 `zfs-failed`.
 */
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

export const datasetPropertiesQuerySchema = z.strictObject({ dataset: datasetNameSchema });

export const datasetPropertiesResponseSchema = z.strictObject({
  type: z.enum(["filesystem", "zvol"]),
  /** A Zvol answers compression and read-only only. */
  properties: datasetPropertiesSchema,
  /** The algorithms offered besides `off`. */
  compressionAlgorithms: z.array(z.string()),
  /** The sync jobs whose folder falls in it or below it (devices 0009): they keep their folder. */
  jobsCopyingInto: z.array(z.strictObject({ id: z.string(), name: z.string() })),
});
export type DatasetPropertiesResponse = z.infer<typeof datasetPropertiesResponseSchema>;

/** `GET /api/pools/:poolId/datasets/properties?dataset=`: 200; 409 `asleep`; 404 `not-found`. */
export const getDatasetPropertiesRoute = {
  method: "GET",
  path: "/api/pools/:poolId/datasets/properties",
  query: datasetPropertiesQuerySchema,
  response: datasetPropertiesResponseSchema,
} as const;

/** Only the properties that change, each a value or `"inherit"`. `endBrowsing` ends the Pool's browse session first. */
export const setDatasetPropertiesBodySchema = z.strictObject({
  dataset: datasetNameSchema,
  changes: someDatasetPropertyChangesSchema,
  endBrowsing: z.boolean().optional(),
});
export type SetDatasetPropertiesBody = z.infer<typeof setDatasetPropertiesBodySchema>;

/**
 * `POST /api/pools/:poolId/datasets/properties`: 200 with the properties read again; 409 `asleep`, `run-active`
 * (mountpoint, read-only), `browse-open` (mountpoint), `busy`, `root-mountpoint`, `mountpoint-not-allowed`,
 * `property-not-applicable`, `folder-not-empty`, `target-in-use`, `target-system`; 404 `not-found`; 502 `zfs-failed`.
 * A refusal or failure that is about one property names it in the error body's `property`, so the drawer shows it
 * on its field. No confirmation and no audit entry (devices 0009). Sync jobs, retention and queued runs never change.
 */
export const setDatasetPropertiesRoute = {
  method: "POST",
  path: "/api/pools/:poolId/datasets/properties",
  body: setDatasetPropertiesBodySchema,
  response: datasetPropertiesResponseSchema,
} as const;
