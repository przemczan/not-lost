import { z } from "zod";
import { MAX_DESTROY_NAMES } from "./helper/operations.ts";
import { datasetNameSchema, snapshotLabelSchema, snapshotNameSchema } from "./helper/names.ts";

/**
 * How a snapshot came to be, from its exact name (snapshots 0001): `notlost-auto-<UTC time>` is automatic,
 * `notlost-manual-<UTC time>` manual, anything else, a near miss included, other.
 */
export const snapshotKindSchema = z.enum(["automatic", "manual", "other"]);
export type SnapshotKind = z.infer<typeof snapshotKindSchema>;

export const AUTOMATIC_SNAPSHOT_NAME = /^notlost-auto-\d{8}T\d{6}Z$/;
export const MANUAL_SNAPSHOT_NAME = /^notlost-manual-\d{8}T\d{6}Z$/;

export function snapshotKindOf(name: string): SnapshotKind {
  if (AUTOMATIC_SNAPSHOT_NAME.test(name)) return "automatic";
  if (MANUAL_SNAPSHOT_NAME.test(name)) return "manual";
  return "other";
}

/**
 * The holds on a snapshot (snapshots 0003, 0005): `protected` holds the `notlost` tag, maybe besides others;
 * `partly-protected`, in the whole-disk scope only, when some of the datasets holding the name have it and some
 * don't; `other-tag` is held only by tags NotLost doesn't own, so it can't release it.
 */
export const snapshotProtectionSchema = z.enum(["none", "protected", "partly-protected", "other-tag"]);
export type SnapshotProtection = z.infer<typeof snapshotProtectionSchema>;

/** What the user may do with a row now. An Other snapshot's need `confirmOther` (snapshots 0005). */
export const snapshotActionSchema = z.enum(["remove", "protect", "unprotect"]);
export type SnapshotAction = z.infer<typeof snapshotActionSchema>;

/**
 * One row of Disk › Snapshots (snapshots 0005): in the whole-disk scope, one name across the datasets that hold it;
 * in a dataset scope, that dataset's own snapshot of that name.
 */
export const snapshotSummarySchema = z.strictObject({
  /** The part after `@`. */
  name: z.string(),
  /** Full ZFS names of the datasets holding it, shallowest first; one in a dataset scope. */
  datasets: z.array(z.string()).min(1),
  /** `notlost:label` of the shallowest dataset holding it, or null. */
  label: z.string().nullable(),
  kind: snapshotKindSchema,
  /** ISO UTC; the earliest `creation` among its datasets. */
  createdAt: z.iso.datetime(),
  /** Summed over the datasets, as ZFS reports each; it changes when neighbouring snapshots go. */
  usedBytes: z.number(),
  /** Summed over the datasets. */
  referencedBytes: z.number(),
  protection: snapshotProtectionSchema,
  /** Open in a Browse session on any of its datasets; those can't be removed meanwhile. */
  beingViewed: z.boolean(),
  actions: z.array(snapshotActionSchema),
});
export type SnapshotSummary = z.infer<typeof snapshotSummarySchema>;

/** The scope of a list or an action: one dataset by its full ZFS name, or null for the whole disk. */
export const snapshotScopeSchema = z.strictObject({ dataset: z.string().nullable() });
export type SnapshotScope = z.infer<typeof snapshotScopeSchema>;

/** Newest first. */
export const snapshotListSchema = z.strictObject({ scope: snapshotScopeSchema, snapshots: z.array(snapshotSummarySchema) });
export type SnapshotList = z.infer<typeof snapshotListSchema>;

/** `dataset=` (empty or absent) is the whole disk. */
export const listSnapshotsQuerySchema = z.strictObject({
  dataset: z.preprocess((value) => (value === "" ? undefined : value), datasetNameSchema.optional()),
});
export type ListSnapshotsQuery = z.infer<typeof listSnapshotsQuerySchema>;

/** Where a dataset's effective policy comes from (snapshots 0005, 0006). */
export const retentionSourceSchema = z.enum(["own", "parent", "pool"]);
export type RetentionSource = z.infer<typeof retentionSourceSchema>;

export const RETENTION_COUNT_MAX = 999;

export const DEFAULT_RETENTION = { days: 7, weeks: 4, months: 6, years: 0 } as const;

const retentionCount = z.number().int().min(0).max(RETENTION_COUNT_MAX);

const retentionFields = { days: retentionCount, weeks: retentionCount, months: retentionCount, years: retentionCount };

const keepsSomething = (policy: { days: number; weeks: number; months: number; years: number }) =>
  policy.days > 0 || policy.weeks > 0 || policy.months > 0 || policy.years > 0;

const keepsSomethingIssue = { message: "At least one count must be 1 or more.", path: ["days"] };

/**
 * How many UTC days, ISO weeks, calendar months and calendar years of automatic snapshots are kept
 * (snapshots 0002, 0005).
 */
export const retentionPolicySchema = z.strictObject(retentionFields).refine(keepsSomething, keepsSomethingIssue);
export type RetentionPolicy = z.infer<typeof retentionPolicySchema>;

/** One Dataset or Zvol of a Pool, for the scope pickers (snapshots 0005, 0006, browse 0006). */
export const datasetSummarySchema = z.strictObject({
  /** The full ZFS name. */
  name: z.string(),
  /** The part below the pool, `""` for the root dataset. */
  path: z.string(),
  type: z.enum(["filesystem", "zvol"]),
  /** Null when unmounted, and for a zvol. */
  mountpoint: z.string().nullable(),
  /** A mounted, unencrypted filesystem: it can be a browse scope. */
  browsable: z.boolean(),
  /** Its own snapshots, not those below it. */
  snapshotCount: z.number().int().nonnegative(),
  retention: z.strictObject({
    source: retentionSourceSchema,
    /** The full name of the dataset the policy comes from; null for the Pool's. */
    from: z.string().nullable(),
    policy: retentionPolicySchema,
  }),
  /** The jobs whose last run targeted it. */
  jobs: z.array(z.strictObject({ id: z.string(), name: z.string() })),
  /** `used`: it, its children and their snapshots. */
  usedBytes: z.number().nonnegative(),
  availableBytes: z.number().nonnegative(),
  /** The sync jobs whose folder falls in it or below it, as `resolveJobTarget` resolves them (devices 0008). */
  jobsCopyingInto: z.array(z.strictObject({ id: z.string(), name: z.string() })),
  /** `off` or an algorithm, as the host names it. */
  compression: z.string(),
  /** Null for none, and for a zvol. */
  quotaBytes: z.number().int().nonnegative().nullable(),
  readOnly: z.boolean(),
  /** A zvol's size; null for a filesystem. */
  sizeBytes: z.number().int().nonnegative().nullable(),
  /** A thin zvol (devices 0010); null for a filesystem. */
  sparse: z.boolean().nullable(),
});
export type DatasetSummary = z.infer<typeof datasetSummarySchema>;

/** In `zfs list` order: parents before children. */
export const datasetListSchema = z.strictObject({ datasets: z.array(datasetSummarySchema) });
export type DatasetList = z.infer<typeof datasetListSchema>;

/** A manual snapshot of `dataset`, recursive below it. The label is trimmed; empty means none. */
export const createSnapshotBodySchema = z.strictObject({
  dataset: datasetNameSchema,
  label: z.string().trim().pipe(snapshotLabelSchema).optional(),
});
export type CreateSnapshotBody = z.infer<typeof createSnapshotBodySchema>;

/**
 * The snapshots a request acts on, by the part after `@`, in a scope: without `dataset`, each name on every dataset
 * that holds it; with it, on that dataset only. Duplicates count once. `confirmOther` must be true when any target
 * is an Other snapshot (snapshots 0005).
 */
export const snapshotNamesBodySchema = z.strictObject({
  dataset: datasetNameSchema.optional(),
  names: z.array(snapshotNameSchema).min(1).max(MAX_DESTROY_NAMES),
  confirmOther: z.boolean().optional(),
});
export type SnapshotNamesBody = z.infer<typeof snapshotNamesBodySchema>;

/**
 * Why a `dataset@name` can't be removed (snapshots 0003, 0005). The first three are checked by the server before
 * any `zfs` call; `zfs-refused` is the dry run's own refusal, such as a clone, with ZFS's message. In the whole-disk
 * scope, one refused target refuses its name on every dataset: the others are refused with the same reason.
 */
export const removalRefusalReasonSchema = z.enum(["not-found", "protected", "being-viewed", "zfs-refused"]);
export type RemovalRefusalReason = z.infer<typeof removalRefusalReasonSchema>;

export const removalPreviewSchema = z.strictObject({
  /** Every `dataset@name` a removal would destroy, by name in the order asked, shallowest dataset first. */
  removable: z.array(z.strictObject({ dataset: z.string(), name: z.string(), reclaimBytes: z.number() })),
  refused: z.array(z.strictObject({ dataset: z.string(), name: z.string(), reason: removalRefusalReasonSchema, message: z.string() })),
  /** The Other names in the request, for the dialog's confirmation. */
  others: z.array(z.string()),
  /** The real space freed by removing every removable one together, from one combined `zfs destroy -nvp` per dataset. */
  totalReclaimBytes: z.number(),
});
export type RemovalPreview = z.infer<typeof removalPreviewSchema>;

/** The outcome for one `dataset@name` of a remove, protect or unprotect: `message` is ZFS's own, or the refusal. */
export const snapshotActionResultSchema = z.strictObject({
  dataset: z.string(),
  name: z.string(),
  ok: z.boolean(),
  message: z.string().nullable(),
});
export type ActionResult = z.infer<typeof snapshotActionResultSchema>;

export const snapshotActionResultsSchema = z.strictObject({ results: z.array(snapshotActionResultSchema) });
export type SnapshotActionResults = z.infer<typeof snapshotActionResultsSchema>;

/** The disk's policy and the datasets' own, by path below the pool. Works while the disk is asleep. */
export const retentionSettingsSchema = z.strictObject({
  disk: retentionPolicySchema,
  datasets: z.array(z.strictObject({ path: z.string(), policy: retentionPolicySchema })),
});
export type RetentionSettings = z.infer<typeof retentionSettingsSchema>;

/** The disk's policy. `confirmLowering` must be true when any count of an effective policy goes down. */
export const saveRetentionBodySchema = z
  .strictObject({ ...retentionFields, confirmLowering: z.boolean().optional() })
  .refine(keepsSomething, keepsSomethingIssue);
export type SaveRetentionBody = z.infer<typeof saveRetentionBodySchema>;

/** A dataset's own policy; null sets it back to its parent's. The root dataset has none of its own. */
export const saveDatasetRetentionBodySchema = z.strictObject({
  dataset: datasetNameSchema,
  policy: retentionPolicySchema.nullable(),
  confirmLowering: z.boolean().optional(),
});
export type SaveDatasetRetentionBody = z.infer<typeof saveDatasetRetentionBodySchema>;

/**
 * What the next prune would remove if `dataset`'s own policy (or the disk's, without `dataset`) were `policy`:
 * in that dataset and each one below it that inherits it. `policy: null` is "use the parent's".
 */
export const previewRetentionBodySchema = z.strictObject({
  dataset: datasetNameSchema.optional(),
  policy: retentionPolicySchema.nullable(),
});
export type PreviewRetentionBody = z.infer<typeof previewRetentionBodySchema>;

/** A snapshot the next prune would remove under a policy. */
export const prunedSnapshotSchema = z.strictObject({
  dataset: z.string(),
  name: z.string(),
  label: z.string().nullable(),
  createdAt: z.iso.datetime(),
  usedBytes: z.number(),
});
export type PrunedSnapshot = z.infer<typeof prunedSnapshotSchema>;

/** `available: false` while the disk is asleep: the list needs the pool. */
export const retentionPreviewSchema = z.discriminatedUnion("available", [
  z.strictObject({
    available: z.literal(true),
    wouldRemove: z.array(prunedSnapshotSchema),
    /** From one combined `zfs destroy -nvp` per dataset. */
    reclaimBytes: z.number(),
  }),
  z.strictObject({ available: z.literal(false) }),
]);
export type RetentionPreview = z.infer<typeof retentionPreviewSchema>;

/**
 * The `code` of a snapshot request's error answer. Besides these, a disk that isn't usable answers its problem
 * code (such as `locked`) with 409, and an unknown disk 404 `not-found`.
 * - `asleep`: the pool isn't imported, also when it was exported between the check and the `zfs` call.
 * - `read-only`: the pool is open read-only, so no snapshot is taken, removed, protected or pruned (devices 0012).
 * - `disk-busy`: the helper is busy with another operation on the pool.
 * - `zfs-failed`: `zfs` refused; the message is its own.
 * - `confirmation-required`: a retention save lowers a count without `confirmLowering`, or a request touches an
 *   Other snapshot without `confirmOther` (snapshots 0005).
 * - `dataset-not-found` (404): the pool has no dataset of that name.
 * - `root-dataset` (400): the root dataset has no policy of its own; edit the disk's.
 */
export const snapshotErrorCodes = [
  "asleep",
  "read-only",
  "disk-busy",
  "zfs-failed",
  "helper-unavailable",
  "confirmation-required",
  "not-found",
  "dataset-not-found",
  "root-dataset",
] as const;
export const snapshotErrorCodeSchema = z.enum(snapshotErrorCodes);
export type SnapshotErrorCode = z.infer<typeof snapshotErrorCodeSchema>;

/**
 * The run warnings the after-run snapshot step sets (snapshots 0004): the snapshot failed (no prune follows),
 * the run was cancelled before it or before pruning, or a destroy of the prune failed.
 */
export const snapshotWarningCodes = ["snapshot-failed", "snapshot-cancelled", "prune-cancelled", "prune-failed"] as const;
export type SnapshotWarningCode = (typeof snapshotWarningCodes)[number];

/** `GET /api/pools/:poolId/datasets`; 404; 409 `asleep` or a disk problem; 503 `helper-unavailable`. */
export const listDatasetsRoute = {
  method: "GET",
  path: "/api/pools/:poolId/datasets",
  response: datasetListSchema,
} as const;

/** `GET /api/pools/:poolId/snapshots?dataset=`; 404 (`dataset-not-found`); 409 `asleep` or a disk problem; 503. */
export const listSnapshotsRoute = {
  method: "GET",
  path: "/api/pools/:poolId/snapshots",
  query: listSnapshotsQuerySchema,
  response: snapshotListSchema,
} as const;

/** `POST /api/pools/:poolId/snapshots`: 201; 400; 404; 409 `asleep` or `disk-busy`; 502 `zfs-failed`; 503. */
export const createSnapshotRoute = {
  method: "POST",
  path: "/api/pools/:poolId/snapshots",
  body: createSnapshotBodySchema,
  response: snapshotSummarySchema,
} as const;

/** `POST /api/pools/:poolId/snapshots/removal-preview`: the dry run; 400; 404; 409; 502; 503. Changes nothing. */
export const previewSnapshotRemovalRoute = {
  method: "POST",
  path: "/api/pools/:poolId/snapshots/removal-preview",
  body: snapshotNamesBodySchema,
  response: removalPreviewSchema,
} as const;

/** `POST /api/pools/:poolId/snapshots/remove`: a result per `dataset@name`; one `snapshot-remove` audit entry; 400; 404; 409; 503. */
export const removeSnapshotsRoute = {
  method: "POST",
  path: "/api/pools/:poolId/snapshots/remove",
  body: snapshotNamesBodySchema,
  response: snapshotActionResultsSchema,
} as const;

/** `POST /api/pools/:poolId/snapshots/protect`: holds tag `notlost`; a result per `dataset@name`; one audit entry. */
export const protectSnapshotsRoute = {
  method: "POST",
  path: "/api/pools/:poolId/snapshots/protect",
  body: snapshotNamesBodySchema,
  response: snapshotActionResultsSchema,
} as const;

/** `POST /api/pools/:poolId/snapshots/unprotect`: releases tag `notlost`; a result per `dataset@name`; one audit entry. */
export const unprotectSnapshotsRoute = {
  method: "POST",
  path: "/api/pools/:poolId/snapshots/unprotect",
  body: snapshotNamesBodySchema,
  response: snapshotActionResultsSchema,
} as const;

/** `GET /api/pools/:poolId/retention`; 404. Works while the disk is asleep. */
export const getRetentionRoute = {
  method: "GET",
  path: "/api/pools/:poolId/retention",
  response: retentionSettingsSchema,
} as const;

/** `PUT /api/pools/:poolId/retention`; 400; 404; 409 `confirmation-required`. Destroys nothing: the next prune does. */
export const saveRetentionRoute = {
  method: "PUT",
  path: "/api/pools/:poolId/retention",
  body: saveRetentionBodySchema,
  response: retentionSettingsSchema,
} as const;

/**
 * `PUT /api/pools/:poolId/retention/dataset`: a dataset's own policy, or null for its parent's; 400 (`root-dataset`);
 * 404 (`dataset-not-found`); 409 `asleep` or `confirmation-required`. Destroys nothing: the next prune does.
 */
export const saveDatasetRetentionRoute = {
  method: "PUT",
  path: "/api/pools/:poolId/retention/dataset",
  body: saveDatasetRetentionBodySchema,
  response: retentionSettingsSchema,
} as const;

/** `POST /api/pools/:poolId/retention/preview`: what the next prune would remove under the policy; 400; 404; 503. */
export const previewRetentionRoute = {
  method: "POST",
  path: "/api/pools/:poolId/retention/preview",
  body: previewRetentionBodySchema,
  response: retentionPreviewSchema,
} as const;
