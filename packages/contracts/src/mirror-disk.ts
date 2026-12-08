import { z } from "zod";
import { confirmationArgument } from "./helper/confirmation.ts";
import { busIdSchema } from "./helper/names.ts";
import { vdevGuidSchema } from "./helper/operations.ts";
import { diskPreparationSchema, preparationCandidateSchema } from "./preparation.ts";

/**
 * Add a mirror disk turns a Single Pool into a two-way Mirror; Replace fills a missing or failing side of a Mirror
 * (devices spec, Add a mirror disk and Replace a mirror disk). The new disk is always used whole.
 */
export const mirrorDiskModeSchema = z.enum(["add", "replace"]);
export type MirrorDiskMode = z.infer<typeof mirrorDiskModeSchema>;

/** The steps, in order: Pick and Wipe as Prepare a disk has them, then Attach (or Replace), then Add disk. */
export const mirrorDiskStepSchema = z.enum(["pick", "wipe", "attach", "add"]);
export type MirrorDiskStep = z.infer<typeof mirrorDiskStepSchema>;

/**
 * Why Add a mirror disk or Replace can't go on now, in the order the server checks them: `asleep`, the Pool isn't
 * imported ("Wake the pool first"); `read-only`, the Pool is open read-only (devices 0012); `run-active`;
 * `resilvering`; `wrong-layout`, Add on a Mirror or Replace on a Single Pool.
 */
export const mirrorDiskBlockSchema = z.enum(["asleep", "read-only", "run-active", "resilvering", "wrong-layout"]);
export type MirrorDiskBlock = z.infer<typeof mirrorDiskBlockSchema>;

/** What becomes of the Disk of a side that leaves once the resilver ends (devices 0011's rule for a Disk with no Pool). */
export const leavingDiskFateSchema = z.enum(["kept", "forgotten"]);
export type LeavingDiskFate = z.infer<typeof leavingDiskFateSchema>;

/** One side of the Pool's mirror as the flow shows it. */
export const mirrorDiskSideSchema = z.strictObject({
  vdevGuid: z.string(),
  /** Null for a member on no Disk. */
  diskId: z.string().nullable(),
  diskLabel: z.string().nullable(),
  /** The side is missing (`missing_since` is set, or the imported pool lists it as absent). */
  missing: z.boolean(),
  /** The Partition's or the Whole disk's size; null when it can't be read, as for a missing side. */
  sizeBytes: z.number().int().nonnegative().nullable(),
});
export type MirrorDiskSide = z.infer<typeof mirrorDiskSideSchema>;

/** A USB disk Pick offers: Prepare's candidate, disabled as "Smaller than the pool" when `tooSmall`. */
export const mirrorDiskCandidateSchema = preparationCandidateSchema.extend({ tooSmall: z.boolean() });
export type MirrorDiskCandidate = z.infer<typeof mirrorDiskCandidateSchema>;

/** The work of the Attach (or Replace) step: `running`, or `failed` with the host's message. */
export const mirrorDiskActivitySchema = z.strictObject({
  status: z.enum(["running", "failed"]),
  message: z.string().nullable(),
});

/**
 * A Pool's Add a mirror disk or Replace, read from the host and the stored members each time, so it resumes after a
 * reload or a server restart. `step` is the first step not done.
 */
export const mirrorDiskChangeSchema = z.strictObject({
  poolId: z.string(),
  poolName: z.string(),
  mode: mirrorDiskModeSchema,
  step: mirrorDiskStepSchema,
  /** Why it can't go on now; null when it can. Checked again by each POST. */
  blocked: mirrorDiskBlockSchema.nullable(),
  /** The side that stays; its size is the least the new disk must hold. */
  staying: mirrorDiskSideSchema,
  /** Replace only: the side that leaves, with what becomes of its Disk. */
  leaving: mirrorDiskSideSchema.extend({ diskFate: leavingDiskFateSchema.nullable() }).nullable(),
  /** Pick's USB disks; empty once a disk is picked. */
  candidates: z.array(mirrorDiskCandidateSchema),
  /** The new disk's bus id, once picked. */
  busId: z.string().nullable(),
  /** The new disk's preparation, for the Wipe and Add disk steps; null before Pick. */
  preparation: diskPreparationSchema.nullable(),
  /** Attach (or Replace) running or failed; null otherwise. */
  activity: mirrorDiskActivitySchema.nullable(),
  /** The new side's vdev GUID, once attached or replaced. */
  newVdevGuid: z.string().nullable(),
});
export type MirrorDiskChange = z.infer<typeof mirrorDiskChangeSchema>;

export const mirrorDiskQuerySchema = z.strictObject({
  mode: mirrorDiskModeSchema,
  /** Replace only: the side that leaves, by vdev GUID. */
  member: vdevGuidSchema.optional(),
  /** The disk picked, kept in the page's address until Attach stores it. */
  busId: busIdSchema.optional(),
});
export type MirrorDiskQuery = z.infer<typeof mirrorDiskQuerySchema>;

/**
 * Why a mirror disk request was refused or failed: the blocks first; `not-found` (the Pool or the member);
 * `too-small`; `not-prepared` (the disk isn't wiped by this flow); `target-in-use`, `target-system` and the
 * confirmation reasons of platform 0016; `attach-failed` or `replace-failed` when the host's command failed, with its
 * message; `helper-unavailable`.
 */
export const mirrorDiskErrorCodes = [
  ...mirrorDiskBlockSchema.options,
  "not-found",
  "too-small",
  "not-prepared",
  "target-in-use",
  "target-system",
  "confirmation-required",
  "confirmation-mismatch",
  "confirmation-expired",
  "confirmation-stale",
  "attach-failed",
  "replace-failed",
  "helper-unavailable",
] as const;
export const mirrorDiskErrorCodeSchema = z.enum(mirrorDiskErrorCodes);
export type MirrorDiskErrorCode = z.infer<typeof mirrorDiskErrorCodeSchema>;

/** `GET /api/pools/:poolId/mirror?mode=&member=&busId=`: 200 with the change; 404 `not-found`. */
export const getMirrorDiskRoute = {
  method: "GET",
  path: "/api/pools/:poolId/mirror",
  query: mirrorDiskQuerySchema,
  response: mirrorDiskChangeSchema,
} as const;

export const startMirrorDiskBodySchema = z.strictObject({ mode: mirrorDiskModeSchema, member: vdevGuidSchema.optional() });
export type StartMirrorDiskBody = z.infer<typeof startMirrorDiskBodySchema>;

/**
 * `POST /api/pools/:poolId/mirror`: starts the flow and takes the `hand` lease, so the Pool stays imported while the
 * new disk is picked and wiped; 200 with the change; 409 a block; 404 `not-found`.
 */
export const startMirrorDiskRoute = {
  method: "POST",
  path: "/api/pools/:poolId/mirror",
  body: startMirrorDiskBodySchema,
  response: mirrorDiskChangeSchema,
} as const;

/** `DELETE /api/pools/:poolId/mirror`: leaves the flow and gives the `hand` lease back; 204. */
export const leaveMirrorDiskRoute = { method: "DELETE", path: "/api/pools/:poolId/mirror" } as const;

export const attachMirrorDiskBodySchema = z.strictObject({ busId: busIdSchema });
export type AttachMirrorDiskBody = z.infer<typeof attachMirrorDiskBodySchema>;

/**
 * `POST /api/pools/:poolId/mirror/attach`: 200 with the change at Add disk, the Pool now a Mirror resilvering; 409 a
 * block, `too-small`, `not-prepared`, `target-in-use` or `target-system`; 502 `attach-failed`.
 */
export const attachMirrorDiskRoute = {
  method: "POST",
  path: "/api/pools/:poolId/mirror/attach",
  body: attachMirrorDiskBodySchema,
  response: mirrorDiskChangeSchema,
} as const;

export const replaceMirrorDiskBodySchema = z.strictObject({
  busId: busIdSchema,
  member: vdevGuidSchema,
  confirmation: confirmationArgument,
});
export type ReplaceMirrorDiskBody = z.infer<typeof replaceMirrorDiskBodySchema>;

/**
 * `POST /api/pools/:poolId/mirror/replace`: 200 with the change at Add disk; 409 as attach, or a confirmation reason;
 * 502 `replace-failed`, which is written to the audit log.
 */
export const replaceMirrorDiskRoute = {
  method: "POST",
  path: "/api/pools/:poolId/mirror/replace",
  body: replaceMirrorDiskBodySchema,
  response: mirrorDiskChangeSchema,
} as const;

/** Why "<pool>'s other disk is lost" was refused: `not-incomplete`, or `not-found` for the Pool or the member. */
export const mirrorDiskLostErrorCodes = ["not-incomplete", "not-found"] as const;
export const mirrorDiskLostErrorCodeSchema = z.enum(mirrorDiskLostErrorCodes);
export type MirrorDiskLostErrorCode = z.infer<typeof mirrorDiskLostErrorCodeSchema>;

export const poolMemberParamsSchema = z.strictObject({ poolId: z.string().min(1), vdevGuid: vdevGuidSchema });

/**
 * `POST /api/pools/:poolId/members/:vdevGuid/lost`, "<pool>'s other disk is lost" (devices 0007): 204; the member on
 * no Disk becomes missing and `pool-incomplete` becomes `pool-degraded`. 409 `not-incomplete` unless the Pool is
 * `pool-incomplete` with exactly this one member on no Disk; 404 `not-found`.
 */
export const markMirrorDiskLostRoute = { method: "POST", path: "/api/pools/:poolId/members/:vdevGuid/lost" } as const;
