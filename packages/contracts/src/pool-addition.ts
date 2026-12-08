import { z } from "zod";
import { confirmationArgument } from "./helper/confirmation.ts";
import { newPoolNameSchema } from "./helper/names.ts";
import { MAX_GPT_PARTITION_NUMBER, freeSpacePartitionSizeSchema, hostPoolSpaceSchema } from "./helper/operations.ts";

/**
 * Add a pool: a new Single Pool on a Disk that is already added, in free space of its GPT, on an empty Partition, or
 * on a Partition left by a destroyed pool (platform 0017, devices spec, Add a pool).
 */

/**
 * Why the Disk offers no space for a new Pool, read from the host: `wrong-table`, an MBR or no table;
 * `whole-disk-pool`, a Pool fills the Disk; `no-space`, no free space or Partition can take one.
 */
export const poolSpaceBlockSchema = z.enum(["wrong-table", "whole-disk-pool", "no-space"]);
export type PoolSpaceBlock = z.infer<typeof poolSpaceBlockSchema>;

/**
 * Why Add a pool can't start now, in the order the server checks them: `not-found`, the Disk isn't plugged in; the
 * space blocks; then, as Export is refused, a Pool on the Disk held by a run (`run-active`), a browse session
 * (`browsing`), a scrub (`scrub-running`) or a resilver (`resilvering`), or open read-only (`read-only`); `busy`,
 * another flow holds the Disk (Remove disk, a mirror disk flow, or another Add).
 */
export const poolAdditionBlockSchema = z.enum([
  "not-found",
  ...poolSpaceBlockSchema.options,
  "run-active",
  "browsing",
  "scrub-running",
  "resilvering",
  "read-only",
  "busy",
]);
export type PoolAdditionBlock = z.infer<typeof poolAdditionBlockSchema>;

const [freeSpaceOption, emptyPartitionOption, destroyedPoolOption, refusedPartitionOption] = hostPoolSpaceSchema.options;

/** A space as the Space step lists it: the helper's, and for a refused Partition the stored Pool on it, if any. */
export const poolSpaceSchema = z.discriminatedUnion("kind", [
  freeSpaceOption,
  emptyPartitionOption,
  destroyedPoolOption,
  refusedPartitionOption.extend({ poolId: z.string().nullable() }),
]);
export type PoolSpace = z.infer<typeof poolSpaceSchema>;

/** One of the Disk's Pools the Add exports first and imports again, by its stored id and name. */
export const poolAdditionDiskPoolSchema = z.strictObject({ id: z.string(), name: z.string() });

/**
 * The Disk's spaces for Add a pool, read from the host after waking the Disk's power only (bind and readiness); its
 * Pools are not imported for it.
 */
export const poolSpaceViewSchema = z.strictObject({
  diskId: z.string(),
  diskLabel: z.string(),
  /** The Disk's USB device, which `partition.clearDestroyedPool`'s confirmation names; null when it isn't found. */
  busId: z.string().nullable(),
  /** Null when the Disk isn't found. */
  sizeBytes: z.number().int().nonnegative().nullable(),
  /** The first reason Add a pool can't start now; null when it can. Checked again when it starts. */
  blocked: poolAdditionBlockSchema.nullable(),
  /** Every free space and Partition by start; empty when the Disk isn't found or offers none. */
  spaces: z.array(poolSpaceSchema),
  /** The Disk's Pools, which the Add exports and imports again. */
  pools: z.array(poolAdditionDiskPoolSchema),
  /** Names a new Pool can't take: the pools imported or importable on this host, as Prepare has them. */
  takenPoolNames: z.array(z.string()),
});
export type PoolSpaceView = z.infer<typeof poolSpaceViewSchema>;

/**
 * `GET /api/disks/:diskId/pool-space`: on the Disk's queue, wakes the Disk's power and reads it, then lets a Disk it
 * powered on sleep again as its setting says; 404 `not-found`; 503 `helper-unavailable`.
 */
export const getPoolSpaceRoute = { method: "GET", path: "/api/disks/:diskId/pool-space", response: poolSpaceViewSchema } as const;

/** The space an Add takes: a free space by its start, with a size or the rest; or a Partition by its number. */
export const poolAdditionSpaceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("free-space"),
    startBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    sizeBytes: freeSpacePartitionSizeSchema,
  }),
  z.strictObject({ kind: z.literal("empty-partition"), number: z.number().int().positive().max(MAX_GPT_PARTITION_NUMBER) }),
  z.strictObject({ kind: z.literal("destroyed-pool"), number: z.number().int().positive().max(MAX_GPT_PARTITION_NUMBER) }),
]);
export type PoolAdditionSpace = z.infer<typeof poolAdditionSpaceSchema>;

/**
 * How far an Add got, stored before each next step (platform 0017): `exporting` the Disk's Pools, `exported`,
 * `partition-written` (free space), `label-cleared` (a destroyed pool's Partition), `pool-created` (and stored),
 * `reimporting` the exported Pools, then `done` or `failed`.
 */
export const poolAdditionStepSchema = z.enum([
  "exporting",
  "exported",
  "partition-written",
  "label-cleared",
  "pool-created",
  "reimporting",
  "done",
  "failed",
]);
export type PoolAdditionStep = z.infer<typeof poolAdditionStepSchema>;

/** A Pool the Add exported: `reimported` is null until it is imported again, false when that failed. */
export const poolAdditionExportedPoolSchema = z.strictObject({
  guid: z.string(),
  /** Null when the Pool is no longer stored. */
  poolId: z.string().nullable(),
  name: z.string(),
  reimported: z.boolean().nullable(),
  /** The host's message when the import failed; null otherwise. */
  message: z.string().nullable(),
});
export type PoolAdditionExportedPool = z.infer<typeof poolAdditionExportedPoolSchema>;

/**
 * Why an Add was refused or failed: the blocks; `not-stored`, `target-in-use`, `target-system`, `space-not-free`,
 * `space-too-small` and `partition-not-free` from the helper's guard; `name-taken`, `folder-not-empty` for the name;
 * the confirmation reasons of platform 0016; `export-failed`, `partition-failed`, `clear-failed` and `create-failed`
 * when the host's command failed, with its message; `interrupted`, a restart part-way through before the Pool was
 * made; `helper-unavailable`.
 */
export const poolAdditionErrorCodes = [
  ...poolAdditionBlockSchema.options,
  "not-stored",
  "target-in-use",
  "target-system",
  "space-not-free",
  "space-too-small",
  "partition-not-free",
  "name-taken",
  "folder-not-empty",
  "confirmation-required",
  "confirmation-mismatch",
  "confirmation-expired",
  "confirmation-stale",
  "export-failed",
  "partition-failed",
  "clear-failed",
  "create-failed",
  "interrupted",
  "helper-unavailable",
] as const;
export const poolAdditionErrorCodeSchema = z.enum(poolAdditionErrorCodes);
export type PoolAdditionErrorCode = z.infer<typeof poolAdditionErrorCodeSchema>;

/** A pool addition as stored: it resumes after a reload, and its re-import after a server or helper restart. */
export const poolAdditionSchema = z.strictObject({
  id: z.string(),
  diskId: z.string(),
  diskLabel: z.string(),
  step: poolAdditionStepSchema,
  poolName: z.string(),
  space: poolAdditionSpaceSchema,
  exportedPools: z.array(poolAdditionExportedPoolSchema),
  /** The new Pool, once stored. */
  poolId: z.string().nullable(),
  /** Why it failed; null unless `failed`. */
  error: z.strictObject({ code: poolAdditionErrorCodeSchema, message: z.string() }).nullable(),
  /** ISO UTC. */
  startedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type PoolAddition = z.infer<typeof poolAdditionSchema>;

export const startPoolAdditionBodySchema = z.strictObject({
  space: poolAdditionSpaceSchema,
  name: newPoolNameSchema,
  /** For a destroyed pool's Partition only: `partition.clearDestroyedPool`'s confirmation, the typed text as typed. */
  confirmation: confirmationArgument.optional(),
});
export type StartPoolAdditionBody = z.infer<typeof startPoolAdditionBodySchema>;

/**
 * `POST /api/disks/:diskId/pool-additions`: checks the blocks, the name and the space, stores the addition and runs
 * it on the Disk's queue; 202 with it at `exporting`. 409 a block, `name-taken`, `folder-not-empty`,
 * `space-not-free`, `space-too-small`, `partition-not-free` or `confirmation-required` (a destroyed pool's Partition
 * without one); 404 `not-found`; 503 `helper-unavailable`.
 */
export const startPoolAdditionRoute = {
  method: "POST",
  path: "/api/disks/:diskId/pool-additions",
  body: startPoolAdditionBodySchema,
  response: poolAdditionSchema,
} as const;

/** `GET /api/pool-additions/:additionId`: 200 with the addition; 404 `not-found`. */
export const getPoolAdditionRoute = { method: "GET", path: "/api/pool-additions/:additionId", response: poolAdditionSchema } as const;

export const poolAdditionParamsSchema = z.strictObject({ additionId: z.string().min(1) });
