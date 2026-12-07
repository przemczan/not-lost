import { z } from "zod";
import { MAX_DESTROY_NAMES } from "./helper/operations.ts";
import { snapshotLabelSchema, snapshotNameSchema } from "./helper/names.ts";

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
 * The holds on a snapshot (snapshots 0003): `protected` holds the `notlost` tag, maybe besides others;
 * `other-tag` is held only by tags NotLost doesn't own, so it can't release it.
 */
export const snapshotProtectionSchema = z.enum(["none", "protected", "other-tag"]);
export type SnapshotProtection = z.infer<typeof snapshotProtectionSchema>;

/** What the user may do with a row now. Other snapshots have none. */
export const snapshotActionSchema = z.enum(["remove", "protect", "unprotect"]);
export type SnapshotAction = z.infer<typeof snapshotActionSchema>;

/** One snapshot of the pool: the same-named snapshots of its datasets, grouped (snapshots 0004). */
export const snapshotSummarySchema = z.strictObject({
  /** The part after `@`. */
  name: z.string(),
  /** `notlost:label` of the pool root, or null. */
  label: z.string().nullable(),
  kind: snapshotKindSchema,
  /** ISO UTC; the pool root's `creation`. */
  createdAt: z.iso.datetime(),
  /** Summed over the datasets, as ZFS reports each; it changes when neighbouring snapshots go. */
  usedBytes: z.number(),
  /** Summed over the datasets. */
  referencedBytes: z.number(),
  protection: snapshotProtectionSchema,
  /** Open in a Browse session; it can't be removed meanwhile. */
  beingViewed: z.boolean(),
  actions: z.array(snapshotActionSchema),
});
export type SnapshotSummary = z.infer<typeof snapshotSummarySchema>;

/** Newest first. */
export const snapshotListSchema = z.strictObject({ snapshots: z.array(snapshotSummarySchema) });
export type SnapshotList = z.infer<typeof snapshotListSchema>;

/** Trimmed; empty means no label. At most 200 characters, no control characters. */
export const createSnapshotBodySchema = z.strictObject({ label: z.string().trim().pipe(snapshotLabelSchema).optional() });
export type CreateSnapshotBody = z.infer<typeof createSnapshotBodySchema>;

/** The snapshots a request acts on, by the part after `@`. Duplicates count once. */
export const snapshotNamesBodySchema = z.strictObject({
  names: z.array(snapshotNameSchema).min(1).max(MAX_DESTROY_NAMES),
});
export type SnapshotNamesBody = z.infer<typeof snapshotNamesBodySchema>;

/**
 * Why a snapshot can't be removed (snapshots 0003). The first four are checked by the server before any `zfs`
 * call; `zfs-refused` is the dry run's own refusal, such as a clone, with ZFS's message.
 */
export const removalRefusalReasonSchema = z.enum(["not-found", "not-notlost", "protected", "being-viewed", "zfs-refused"]);
export type RemovalRefusalReason = z.infer<typeof removalRefusalReasonSchema>;

export const removalPreviewSchema = z.strictObject({
  /** What a removal would destroy, in the order asked. */
  removable: z.array(
    z.strictObject({
      name: z.string(),
      /** Every `pool/dataset@name` that would go. */
      candidates: z.array(z.string()),
      /** The dry run's figure for this snapshot alone. */
      reclaimBytes: z.number(),
    }),
  ),
  refused: z.array(z.strictObject({ name: z.string(), reason: removalRefusalReasonSchema, message: z.string() })),
  /** The real space freed by removing every removable one together, from one combined `zfs destroy -nvp`. */
  totalReclaimBytes: z.number(),
});
export type RemovalPreview = z.infer<typeof removalPreviewSchema>;

/** The outcome for one snapshot of a remove, protect or unprotect: `message` is ZFS's own, or the refusal. */
export const snapshotActionResultSchema = z.strictObject({
  name: z.string(),
  ok: z.boolean(),
  message: z.string().nullable(),
});
export type ActionResult = z.infer<typeof snapshotActionResultSchema>;

export const snapshotActionResultsSchema = z.strictObject({ results: z.array(snapshotActionResultSchema) });
export type SnapshotActionResults = z.infer<typeof snapshotActionResultsSchema>;

export const RETENTION_COUNT_MAX = 999;

export const DEFAULT_RETENTION = { days: 7, weeks: 4, months: 6 } as const;

const retentionCount = z.number().int().min(0).max(RETENTION_COUNT_MAX);

const retentionFields = { days: retentionCount, weeks: retentionCount, months: retentionCount };

const keepsSomething = (policy: { days: number; weeks: number; months: number }) =>
  policy.days > 0 || policy.weeks > 0 || policy.months > 0;

const keepsSomethingIssue = { message: "At least one count must be 1 or more.", path: ["days"] };

/** How many UTC days, ISO weeks and calendar months of automatic snapshots a disk keeps (snapshots 0002). */
export const retentionPolicySchema = z.strictObject(retentionFields).refine(keepsSomething, keepsSomethingIssue);
export type RetentionPolicy = z.infer<typeof retentionPolicySchema>;

/** `confirmLowering` must be true when any count goes down. */
export const saveRetentionBodySchema = z
  .strictObject({ ...retentionFields, confirmLowering: z.boolean().optional() })
  .refine(keepsSomething, keepsSomethingIssue);
export type SaveRetentionBody = z.infer<typeof saveRetentionBodySchema>;

/** A snapshot the next prune would remove under a policy. */
export const prunedSnapshotSchema = z.strictObject({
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
    /** From one combined `zfs destroy -nvp`. */
    reclaimBytes: z.number(),
  }),
  z.strictObject({ available: z.literal(false) }),
]);
export type RetentionPreview = z.infer<typeof retentionPreviewSchema>;

/**
 * The `code` of a snapshot request's error answer. Besides these, a disk that isn't usable answers its problem
 * code (such as `locked`) with 409, and an unknown disk 404 `not-found`.
 * - `asleep`: the pool isn't imported, also when it was exported between the check and the `zfs` call.
 * - `disk-busy`: the helper is busy with another operation on the pool.
 * - `zfs-failed`: `zfs` refused; the message is its own.
 * - `confirmation-required`: a retention save lowers a count without `confirmLowering`.
 */
export const snapshotErrorCodes = [
  "asleep",
  "disk-busy",
  "zfs-failed",
  "helper-unavailable",
  "confirmation-required",
  "not-found",
] as const;
export const snapshotErrorCodeSchema = z.enum(snapshotErrorCodes);
export type SnapshotErrorCode = z.infer<typeof snapshotErrorCodeSchema>;

/**
 * The run warnings the after-run snapshot step sets (snapshots 0004): the snapshot failed (no prune follows),
 * the run was cancelled before it or before pruning, or a destroy of the prune failed.
 */
export const snapshotWarningCodes = ["snapshot-failed", "snapshot-cancelled", "prune-cancelled", "prune-failed"] as const;
export type SnapshotWarningCode = (typeof snapshotWarningCodes)[number];

/** `GET /api/disks/:diskId/snapshots`; 404; 409 `asleep` or a disk problem; 503 `helper-unavailable`. */
export const listSnapshotsRoute = {
  method: "GET",
  path: "/api/disks/:diskId/snapshots",
  response: snapshotListSchema,
} as const;

/** `POST /api/disks/:diskId/snapshots`: 201; 400; 404; 409 `asleep` or `disk-busy`; 502 `zfs-failed`; 503. */
export const createSnapshotRoute = {
  method: "POST",
  path: "/api/disks/:diskId/snapshots",
  body: createSnapshotBodySchema,
  response: snapshotSummarySchema,
} as const;

/** `POST /api/disks/:diskId/snapshots/removal-preview`: the dry run; 400; 404; 409; 502; 503. Changes nothing. */
export const previewSnapshotRemovalRoute = {
  method: "POST",
  path: "/api/disks/:diskId/snapshots/removal-preview",
  body: snapshotNamesBodySchema,
  response: removalPreviewSchema,
} as const;

/** `POST /api/disks/:diskId/snapshots/remove`: a result per name; one `snapshot-remove` audit entry; 400; 404; 409; 503. */
export const removeSnapshotsRoute = {
  method: "POST",
  path: "/api/disks/:diskId/snapshots/remove",
  body: snapshotNamesBodySchema,
  response: snapshotActionResultsSchema,
} as const;

/** `POST /api/disks/:diskId/snapshots/protect`: holds tag `notlost`; a result per name; one audit entry. */
export const protectSnapshotsRoute = {
  method: "POST",
  path: "/api/disks/:diskId/snapshots/protect",
  body: snapshotNamesBodySchema,
  response: snapshotActionResultsSchema,
} as const;

/** `POST /api/disks/:diskId/snapshots/unprotect`: releases tag `notlost`; a result per name; one audit entry. */
export const unprotectSnapshotsRoute = {
  method: "POST",
  path: "/api/disks/:diskId/snapshots/unprotect",
  body: snapshotNamesBodySchema,
  response: snapshotActionResultsSchema,
} as const;

/** `GET /api/disks/:diskId/retention`; 404. Works while the disk is asleep. */
export const getRetentionRoute = {
  method: "GET",
  path: "/api/disks/:diskId/retention",
  response: retentionPolicySchema,
} as const;

/** `PUT /api/disks/:diskId/retention`; 400; 404; 409 `confirmation-required`. Destroys nothing: the next prune does. */
export const saveRetentionRoute = {
  method: "PUT",
  path: "/api/disks/:diskId/retention",
  body: saveRetentionBodySchema,
  response: retentionPolicySchema,
} as const;

/** `POST /api/disks/:diskId/retention/preview`: what the next prune would remove under the policy; 400; 404; 503. */
export const previewRetentionRoute = {
  method: "POST",
  path: "/api/disks/:diskId/retention/preview",
  body: retentionPolicySchema,
  response: retentionPreviewSchema,
} as const;
