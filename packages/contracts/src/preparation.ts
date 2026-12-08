import { z } from "zod";
import { confirmationArgument } from "./helper/confirmation.ts";
import { busIdSchema, newPoolNameSchema, poolNameSchema } from "./helper/names.ts";
import { MAX_NEW_PARTITIONS, createdPoolSchema, hostPartitionSchema, newPartitionSizeSchema } from "./helper/operations.ts";
import { diskAdditionSchema, diskLabelSchema } from "./disks.ts";

/** The steps of Prepare a disk (screens.md, Prepare a disk), in order. */
export const preparationStepSchema = z.enum(["pick", "wipe", "partitions", "pools", "add"]);
export type PreparationStep = z.infer<typeof preparationStepSchema>;

/**
 * Why a USB disk can't be picked: `added` as a Disk already; `target-in-use` (mounted, in swap, held, or holding an
 * imported pool) with the helper's message; `target-system`, holding the system.
 */
export const preparationBlockSchema = z.discriminatedUnion("reason", [
  z.strictObject({ reason: z.literal("added"), diskId: z.string(), label: z.string() }),
  z.strictObject({ reason: z.literal("target-in-use"), message: z.string() }),
  z.strictObject({ reason: z.literal("target-system") }),
]);
export type PreparationBlock = z.infer<typeof preparationBlockSchema>;

/** What `disk.readLayout` found on a disk, as Pick a disk sums it up ("2 partitions: ext4, ntfs", "1 ZFS pool: old-backup"). */
export const layoutSummarySchema = z.strictObject({
  /** No partition table, partition or signature. */
  empty: z.boolean(),
  partitions: z.number().int().nonnegative(),
  /** The file systems found on the disk and its partitions, each once, ZFS members left out. */
  fileSystems: z.array(z.string()),
  /** The ZFS pools found on it, by name. */
  pools: z.array(z.string()),
});
export type LayoutSummary = z.infer<typeof layoutSummarySchema>;

/** A USB disk that isn't internal, offered by Pick a disk; disabled with why when `blocked` isn't null. */
export const preparationCandidateSchema = z.strictObject({
  busId: z.string(),
  vendor: z.string(),
  product: z.string(),
  serial: z.string(),
  model: z.string().nullable(),
  sizeBytes: z.number().nullable(),
  /** Null when the layout couldn't be read, as for a blocked disk. */
  layout: layoutSummarySchema.nullable(),
  blocked: preparationBlockSchema.nullable(),
});
export type PreparationCandidate = z.infer<typeof preparationCandidateSchema>;

/** `GET /api/disk-preparations/candidates`: every USB disk, an unbound one bound first so its layout can be read. */
export const listPreparationCandidatesRoute = {
  method: "GET",
  path: "/api/disk-preparations/candidates",
  response: z.strictObject({ candidates: z.array(preparationCandidateSchema) }),
} as const;

/** Where a step's work stands: `idle` before it ran, `running`, or `failed` with the host's message. */
export const preparationActivitySchema = z.strictObject({
  step: z.enum(["wipe", "partitions", "pools", "add"]),
  status: z.enum(["running", "failed"]),
  message: z.string().nullable(),
});
export type PreparationActivity = z.infer<typeof preparationActivitySchema>;

/** A Pool row of the Pools step: where it goes, its name once given, and how its creation went. */
export const preparationPoolSchema = z.strictObject({
  /** The Partition's number, or `"whole"` for the Whole disk. */
  partition: z.union([z.number().int().positive(), z.literal("whole")]),
  sizeBytes: z.number().nonnegative(),
  /** Null until the user names it. */
  name: z.string().nullable(),
  status: z.enum(["waiting", "creating", "created", "failed"]),
  /** The host's message when it failed. */
  message: z.string().nullable(),
  /** Set once it is created. */
  guid: z.string().nullable(),
});
export type PreparationPool = z.infer<typeof preparationPoolSchema>;

/** What the wipe of this preparation removed, for the done Wipe step ("Wiped · 2 partitions and 1 pool removed"). */
export const preparationWipedSchema = z.strictObject({
  partitions: z.number().int().nonnegative(),
  pools: z.array(z.string()),
});

/**
 * One disk's preparation, read from the host each time (devices spec, Prepare a disk). `step` is the first step not
 * done. `startAgain`: the helper no longer knows the disk is being prepared (it restarted); with `createdPools`, the
 * way on is Add disk instead of a new wipe. `diskGone`: the disk is no longer listed.
 */
export const diskPreparationSchema = z.strictObject({
  busId: z.string(),
  /** Null when the disk is gone. */
  disk: z
    .strictObject({
      vendor: z.string(),
      product: z.string(),
      serial: z.string(),
      model: z.string().nullable(),
      sizeBytes: z.number().nullable(),
    })
    .nullable(),
  step: preparationStepSchema,
  beingPrepared: z.boolean(),
  startAgain: z.boolean(),
  diskGone: z.boolean(),
  /** The disk's Partitions as read now; empty when it has none or is gone. */
  partitions: z.array(hostPartitionSchema),
  /** The pools found on the disk now, by name, as the Wipe step shows them. */
  poolsFound: z.array(z.string()),
  /** Set once this preparation wiped the disk. */
  wiped: preparationWipedSchema.nullable(),
  /** The user chose Whole disk at Partitions: Pools has one row for the Whole disk. */
  wholeDisk: z.boolean(),
  /** One row per Partition, or one for the Whole disk; empty before Partitions is done. */
  pools: z.array(preparationPoolSchema),
  /** The pools this preparation created that have no Pool yet: the only ones Back out may destroy. */
  createdPools: z.array(createdPoolSchema),
  /** The work of the current step, or null when none runs or failed. */
  activity: preparationActivitySchema.nullable(),
  /** The Add disk of the last step, once started. */
  addition: diskAdditionSchema.nullable(),
  /** Names a new Pool can't take: the pools imported or importable on this host. */
  takenPoolNames: z.array(z.string()),
});
export type DiskPreparation = z.infer<typeof diskPreparationSchema>;

export const preparationParamsSchema = z.strictObject({ busId: busIdSchema });

/** `GET /api/disk-preparations/:busId`; 409 `target-in-use` or `target-system`; 503 `helper-unavailable`. */
export const getPreparationRoute = {
  method: "GET",
  path: "/api/disk-preparations/:busId",
  response: diskPreparationSchema,
} as const;

export const wipeDiskBodySchema = z.strictObject({ confirmation: confirmationArgument });
export type WipeDiskBody = z.infer<typeof wipeDiskBodySchema>;

/**
 * `POST /api/disk-preparations/:busId/wipe`: 200 with the preparation once wiped; 409 `already-added`,
 * `target-in-use`, `target-system` or a confirmation refusal (`confirmation-required`, `-mismatch`, `-expired`,
 * `-stale`); 404 `not-found` when the disk is gone; 502 `wipe-failed` when the host's commands failed, which is
 * written to the audit log.
 */
export const wipeDiskRoute = {
  method: "POST",
  path: "/api/disk-preparations/:busId/wipe",
  body: wipeDiskBodySchema,
  response: diskPreparationSchema,
} as const;

export const writePartitionsBodySchema = z.union([
  z.strictObject({ layout: z.literal("whole") }),
  z.strictObject({
    partitions: z
      .array(z.strictObject({ sizeBytes: newPartitionSizeSchema }))
      .min(1)
      .max(MAX_NEW_PARTITIONS),
  }),
]);
export type WritePartitionsBody = z.infer<typeof writePartitionsBodySchema>;

/**
 * `POST /api/disk-preparations/:busId/partitions`: 200 with the preparation. Whole disk writes nothing and goes on to
 * Pools. 400 `invalid-partitions` (a size not whole MiB, `"rest"` before the last, more than the disk holds); 409
 * `not-prepared` or `target-in-use`; 502 `partitions-failed` with the host's message.
 */
export const writePartitionsRoute = {
  method: "POST",
  path: "/api/disk-preparations/:busId/partitions",
  body: writePartitionsBodySchema,
  response: diskPreparationSchema,
} as const;

/**
 * `POST /api/disk-preparations/:busId/partitions/back`, Back on Pools: 200 with the preparation at Partitions again.
 * Only Whole disk goes back this way, as it wrote nothing; written partitions need a wipe. 409 `not-prepared` once a
 * pool is created or the partition table is written.
 */
export const backToPartitionsRoute = {
  method: "POST",
  path: "/api/disk-preparations/:busId/partitions/back",
  body: z.strictObject({}),
  response: diskPreparationSchema,
} as const;

export const createPoolsBodySchema = z.strictObject({
  pools: z
    .array(
      z.strictObject({
        partition: z.union([z.number().int().positive().max(MAX_NEW_PARTITIONS), z.literal("whole")]),
        name: newPoolNameSchema,
      }),
    )
    .min(1)
    .max(MAX_NEW_PARTITIONS),
});
export type CreatePoolsBody = z.infer<typeof createPoolsBodySchema>;

/**
 * `POST /api/disk-preparations/:busId/pools`: 200 with the preparation, each Pool row `created` or `failed` with the
 * host's message; a Pool already created is left as it is, so Try again retries only the failed ones. 400
 * `invalid-name` or `duplicate-name`; 409 `name-taken`, `not-prepared` or `target-in-use`.
 */
export const createPoolsRoute = {
  method: "POST",
  path: "/api/disk-preparations/:busId/pools",
  body: createPoolsBodySchema,
  response: diskPreparationSchema,
} as const;

export const destroyPreparedPoolBodySchema = z.strictObject({ pool: poolNameSchema, confirmation: confirmationArgument });
export type DestroyPreparedPoolBody = z.infer<typeof destroyPreparedPoolBodySchema>;

/**
 * `POST /api/disk-preparations/:busId/pools/destroy`, Back out after Pools: 200 with the preparation; 409
 * `not-created-here` for a pool this preparation didn't create or that has a Pool, `busy`, `target-system` or a
 * confirmation refusal; 502 `destroy-failed` with the host's message, which is written to the audit log.
 */
export const destroyPreparedPoolRoute = {
  method: "POST",
  path: "/api/disk-preparations/:busId/pools/destroy",
  body: destroyPreparedPoolBodySchema,
  response: diskPreparationSchema,
} as const;

export const addPreparedDiskBodySchema = z.strictObject({ label: diskLabelSchema });
export type AddPreparedDiskBody = z.infer<typeof addPreparedDiskBodySchema>;

/**
 * `POST /api/disk-preparations/:busId/add`: 202 with the preparation. Starts Add disk without the wake and confirms
 * the pools it finds when they are this preparation's; its progress is the preparation's `addition`. 400
 * `label-missing`; 409 `label-in-use`, `already-added` or `not-listed`.
 */
export const addPreparedDiskRoute = {
  method: "POST",
  path: "/api/disk-preparations/:busId/add",
  body: addPreparedDiskBodySchema,
  response: diskPreparationSchema,
} as const;

/** On `/api/disks/events`: a preparation changed, such as a Pool row going from Creating to Created. */
export const diskPreparationEventSchema = z.strictObject({ type: z.literal("disk.preparation"), preparation: diskPreparationSchema });
