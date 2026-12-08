import { z } from "zod";
import { fileEntrySchema, fileHeaderSchema, fileRangeRequestSchema } from "./files.ts";
import {
  busIdSchema,
  datasetNameSchema,
  fileViewSchema,
  newPoolNameSchema,
  newSnapshotNameSchema,
  poolGuidSchema,
  poolNameSchema,
  relativePathSchema,
  snapshotLabelSchema,
  snapshotNameSchema,
  uuidSchema,
  zvolSizeBytesSchema,
} from "./names.ts";
import { smartReadingSchema } from "../smart.ts";
import { confirmationArgument } from "./confirmation.ts";
import { rsyncRunResultSchema, rsyncRunSummarySchema } from "./rsync.ts";
import { datasetPropertiesSchema, newDatasetPropertiesSchema, someDatasetPropertyChangesSchema } from "./properties.ts";

export const HELPER_PROTOCOL_VERSION = 2;
export const MAX_RSYNC_EXCLUDES = 100;
export const MAX_EXCLUDE_LENGTH = 1024;
export const MAX_DESTROY_NAMES = 500;
export const MAX_SECRET_PLAINTEXT_BYTES = 1024;

/**
 * - `unary`: one `result` line.
 * - `run`: a `run` line, `event` lines, then an `end` line with the result; owned by the helper.
 * - `entries`: `entries` lines, then an `end` line.
 * - `file`: a `file` line, then raw bytes.
 */
export type HelperOperationKind = "unary" | "run" | "entries" | "file";

interface OperationDefinition {
  readonly kind: HelperOperationKind;
  /** Changes host state, so it takes a per-target lock and is audited by the caller. */
  readonly mutating: boolean;
  readonly arguments: z.ZodType;
  /** `unary`: the result line. `run`: the final result. `entries`: one entry. `file`: the file line. */
  readonly result: z.ZodType;
}

function operation<Arguments extends z.ZodType, Result extends z.ZodType, Kind extends HelperOperationKind>(
  kind: Kind,
  mutating: boolean,
  args: Arguments,
  result: Result,
): { readonly kind: Kind; readonly mutating: boolean; readonly arguments: Arguments; readonly result: Result } {
  return { kind, mutating, arguments: args, result };
}

const noArguments = z.strictObject({});
const nothing = z.strictObject({});
const pool = z.strictObject({ pool: poolNameSchema });
/** One `dataset@name`: any valid snapshot name, Other names included (snapshots 0005). */
const datasetSnapshot = z.strictObject({ dataset: datasetNameSchema, name: snapshotNameSchema });
const busId = z.strictObject({ busId: busIdSchema });
const guid = z.strictObject({ guid: poolGuidSchema });
const mountId = z.strictObject({ mountId: uuidSchema });
const fileTarget = { dataset: datasetNameSchema, view: fileViewSchema, path: relativePathSchema };

const usbDeviceSchema = z.strictObject({
  busId: z.string(),
  vendor: z.string(),
  product: z.string(),
  serial: z.string(),
  bound: z.boolean(),
  fingerprint: z.string(),
  blockDevices: z.array(z.string()).readonly(),
  model: z.string().nullable(),
  sizeBytes: z.number().nullable(),
});

/**
 * A pool's shape as the host reads it (devices 0006): `single`, one device; `mirror`, a two-way mirror; `other`,
 * anything else (raidz, a stripe, a wider mirror, log, cache or spare devices), which NotLost never touches.
 */
export const hostPoolLayoutSchema = z.enum(["single", "mirror", "other"]);
export type HostPoolLayout = z.infer<typeof hostPoolLayoutSchema>;

/** One leaf device of a pool, read from its ZFS label (`zdb -l`), read-only. */
export const hostPoolMemberSchema = z.strictObject({
  /** Decimal text, as a pool GUID. */
  vdevGuid: z.string(),
  /** The kernel name of the disk holding it, such as `sdb`. */
  disk: z.string(),
  /** The GPT unique id (`PARTUUID`) of the Partition it is on; null for a Whole disk. */
  partitionUuid: z.string().nullable(),
  /** The Partition's number on its disk, such as 2 for `sdb2`; null for a Whole disk. */
  partitionNumber: z.number().int().positive().nullable(),
  wholeDisk: z.boolean(),
});
export type HostPoolMember = z.infer<typeof hostPoolMemberSchema>;

const importablePoolSchema = z.strictObject({
  name: z.string(),
  guid: z.string(),
  state: z.string(),
  heldElsewhere: z.boolean(),
  devices: z.array(z.string()).readonly(),
  layout: hostPoolLayoutSchema,
  members: z.array(hostPoolMemberSchema).readonly(),
  /** The vdev GUIDs of the leaves in the label's top-level mirror that have no device present (devices 0007). */
  absentMembers: z.array(z.string()).readonly(),
});

export const importedPoolSchema = z.strictObject({
  name: z.string(),
  guid: z.string(),
  sizeBytes: z.number(),
  allocatedBytes: z.number(),
  freeBytes: z.number(),
  health: z.string(),
  devices: z.array(z.string()).readonly(),
  layout: hostPoolLayoutSchema,
  members: z.array(hostPoolMemberSchema).readonly(),
  /** The vdev GUIDs of the leaves in the label's top-level mirror that have no device present (devices 0007). */
  absentMembers: z.array(z.string()).readonly(),
  /** The pool's `readonly` property: imported with `readonly=on` (devices 0012). */
  readOnly: z.boolean(),
});

/** A pool's or a member's state, in ZFS's words (platform 0015). */
export const hostPoolHealthStateSchema = z.enum(["online", "degraded", "faulted", "offline", "unavailable", "removed", "suspended"]);
export type HostPoolHealthState = z.infer<typeof hostPoolHealthStateSchema>;

export const hostPoolStatusMemberSchema = z.strictObject({
  vdevGuid: z.string(),
  /** The kernel name of the disk holding the leaf, or a file's path; null when the leaf is missing. */
  device: z.string().nullable(),
  state: hostPoolHealthStateSchema,
  readErrors: z.number().int().nonnegative(),
  writeErrors: z.number().int().nonnegative(),
  checksumErrors: z.number().int().nonnegative(),
  /** The leaf's side of a `replacing` vdev while ZFS resilvers onto a new device; null outside one (platform 0015). */
  replacing: z.enum(["old", "new"]).nullable(),
});

export const hostPoolScanSchema = z.strictObject({
  kind: z.enum(["scrub", "resilver"]),
  state: z.enum(["running", "finished", "canceled"]),
  progress: z.number().min(0).max(1),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  bytesRepaired: z.number().nonnegative(),
  errors: z.number().int().nonnegative(),
});
export type HostPoolScan = z.infer<typeof hostPoolScanSchema>;

/** An imported pool's status, as `FileSystemPort.poolStatus` answers it (platform 0015). */
export const hostPoolStatusSchema = z.strictObject({
  state: hostPoolHealthStateSchema,
  members: z.array(hostPoolStatusMemberSchema).readonly(),
  scan: hostPoolScanSchema.nullable(),
  dataErrors: z.number().int().nonnegative(),
  message: z.string().nullable(),
});
export type HostPoolStatus = z.infer<typeof hostPoolStatusSchema>;

const datasetSchema = z.strictObject({
  name: z.string(),
  type: z.enum(["filesystem", "zvol"]),
  mounted: z.boolean(),
  mountpoint: z.string().nullable(),
  /** Null for a zvol. */
  canMount: z.enum(["on", "off", "noauto"]).nullable(),
  encrypted: z.boolean(),
  usedBytes: z.number().nonnegative(),
  availableBytes: z.number().nonnegative(),
  /** `off` or an algorithm, as the host names it. */
  compression: z.string(),
  /** Null for none, and for a zvol. */
  quotaBytes: z.number().int().nonnegative().nullable(),
  readOnly: z.boolean(),
  /** A zvol's `volsize`; null for a filesystem. */
  sizeBytes: z.number().int().nonnegative().nullable(),
  /** A zvol's `refreservation` is below its `volsize` (devices 0010); null for a filesystem. */
  sparse: z.boolean().nullable(),
});

/** Every Dataset, Zvol and snapshot a destroy takes, grouped by kind, each by its full name, the target included. */
export const destroyGoesSchema = z.strictObject({
  datasets: z.array(z.string()).readonly(),
  zvols: z.array(z.string()).readonly(),
  snapshots: z.array(z.string()).readonly(),
});
export type DestroyGoes = z.infer<typeof destroyGoesSchema>;

/** A Partition of a disk, as `disk.readLayout` reads it (platform 0015). */
export const hostPartitionSchema = z.strictObject({
  number: z.number().int().positive(),
  /** The GPT unique id, lower case. */
  uuid: z.string(),
  /** The GPT partition type, upper case. */
  typeGuid: z.string(),
  /** Where it starts on the disk, in bytes. */
  startBytes: z.number().int().nonnegative(),
  sizeBytes: z.number().int().nonnegative(),
  /** The file system or member type found on it, such as `zfs_member`; null for none. */
  fileSystem: z.string().nullable(),
  /** The file system's label, such as a ZFS member's pool name; null for none. */
  label: z.string().nullable(),
});
export type HostPartition = z.infer<typeof hostPartitionSchema>;

/** A gap of a GPT a new Partition can take, both ends on whole MiB, at least 64 MiB (platform 0017). */
export const freeSpaceSchema = z.strictObject({
  startBytes: z.number().int().nonnegative(),
  sizeBytes: z.number().int().positive(),
});
export type FreeSpace = z.infer<typeof freeSpaceSchema>;

/** A whole disk's partition table, partitions and signatures (platform 0015). */
export const hostDiskLayoutSchema = z.strictObject({
  sizeBytes: z.number().int().nonnegative(),
  /** The disk's logical sector size. */
  logicalSectorBytes: z.number().int().positive(),
  tableType: z.enum(["gpt", "dos"]).nullable(),
  partitions: z.array(hostPartitionSchema).readonly(),
  /** The free spaces of a GPT, by start; empty for any other table (platform 0017). */
  freeSpaces: z.array(freeSpaceSchema).readonly(),
  /** Everything `wipefs` finds on the disk and its partitions, such as `gpt` on `sdb` or `zfs_member` on `sdb1`. */
  signatures: z.array(z.strictObject({ device: z.string(), type: z.string() })).readonly(),
});
export type HostDiskLayout = z.infer<typeof hostDiskLayoutSchema>;

/** A pool `pool.create` made on a disk being prepared, until the disk is added or the pool destroyed. */
export const createdPoolSchema = z.strictObject({ name: z.string(), guid: z.string() });
export type CreatedPool = z.infer<typeof createdPoolSchema>;

export const MAX_NEW_PARTITIONS = 16;
/** GPT numbers a Partition can have. */
export const MAX_GPT_PARTITION_NUMBER = 128;

/** One partition `disk.writePartitionTable` writes: whole MiB, or `"rest"` on the last one only (checked by the helper). */
export const newPartitionSizeSchema = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.literal("rest")]);

/**
 * Where `pool.create` puts a pool: a Partition by its number, or the Whole disk. A disk being prepared has at most
 * `MAX_NEW_PARTITIONS`; a stored Disk's Partition can have any GPT number, and never takes the Whole disk.
 */
export const poolDeviceSchema = z.strictObject({
  busId: busIdSchema,
  partition: z.union([z.number().int().positive().max(MAX_GPT_PARTITION_NUMBER), z.literal("whole")]),
});
export type PoolDevice = z.infer<typeof poolDeviceSchema>;

/**
 * Why a stored Disk offers no space for a new Pool (platform 0017): `wrong-table`, an MBR or no table;
 * `whole-disk-pool`, a Pool fills the disk.
 */
export const poolSpaceDiskBlockSchema = z.enum(["wrong-table", "whole-disk-pool"]);
export type PoolSpaceDiskBlock = z.infer<typeof poolSpaceDiskBlockSchema>;

/**
 * Why a Partition of a stored Disk can't take a new Pool (platform 0017): `file-system`, another file system;
 * `pool-label`, an active or exported pool's label, the Disk's own Pools included; `known-pool`, a destroyed pool's
 * label whose GUID is imported, importable or stored; `unknown-signature`, a signature the helper doesn't know, or one
 * beside a ZFS label.
 */
export const partitionRefusalSchema = z.enum(["file-system", "pool-label", "known-pool", "unknown-signature"]);
export type PartitionRefusal = z.infer<typeof partitionRefusalSchema>;

/** A pool's name and GUID as a destroyed pool's label holds them. */
export const destroyedPoolSchema = z.strictObject({ name: z.string(), guid: z.string() });
export type DestroyedPool = z.infer<typeof destroyedPoolSchema>;

/**
 * A space of a stored Disk as Add a pool sees it (platform 0017): free space; an empty Partition; a Partition whose
 * only signature is a destroyed pool's label; or a Partition refused with its reason and what was found (the file
 * system's type, or the pool's name), for the screen.
 */
export const hostPoolSpaceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("free-space"), startBytes: z.number().int().nonnegative(), sizeBytes: z.number().int().positive() }),
  z.strictObject({ kind: z.literal("empty-partition"), number: z.number().int().positive(), sizeBytes: z.number().int().nonnegative() }),
  z.strictObject({
    kind: z.literal("destroyed-pool"),
    number: z.number().int().positive(),
    sizeBytes: z.number().int().nonnegative(),
    oldPool: destroyedPoolSchema,
  }),
  z.strictObject({
    kind: z.literal("refused-partition"),
    number: z.number().int().positive(),
    sizeBytes: z.number().int().nonnegative(),
    reason: partitionRefusalSchema,
    /** What was found: the file system's or signature's type, or the pool's name; null when nothing names it. */
    found: z.string().nullable(),
  }),
]);
export type HostPoolSpace = z.infer<typeof hostPoolSpaceSchema>;

/** A new Partition's size in free space: whole MiB of at least 64 MiB, or the rest of the free space (checked by the helper). */
export const freeSpacePartitionSizeSchema = z.union([z.number().int().positive().max(Number.MAX_SAFE_INTEGER), z.literal("rest")]);

/** A leaf vdev's GUID as ZFS prints it: decimal text, never 0. */
export const vdevGuidSchema = z.string().regex(/^[1-9]\d{0,19}$/);

/** The new side of a mirror: always the Whole disk of a disk being prepared (devices 0006). */
export const mirrorDiskDeviceSchema = z.strictObject({ busId: busIdSchema, partition: z.literal("whole") });
export type MirrorDiskDevice = z.infer<typeof mirrorDiskDeviceSchema>;

/** The disk a `disk.wipe` named, as the audit log records a disk that has no `disks` row (platform 0016). */
export const wipedDiskSchema = z.strictObject({
  busId: z.string(),
  fingerprint: z.string(),
  model: z.string().nullable(),
  sizeBytes: z.number().nullable(),
});
export type WipedDisk = z.infer<typeof wipedDiskSchema>;

/** What a wipe takes: each partition with its size and file system, and the pools found on the disk, by name. */
export const wipeGoesSchema = z.strictObject({
  partitions: z
    .array(z.strictObject({ number: z.number().int().positive(), sizeBytes: z.number().nonnegative(), fileSystem: z.string().nullable() }))
    .readonly(),
  pools: z.array(z.string()).readonly(),
});
export type WipeGoes = z.infer<typeof wipeGoesSchema>;

/** The operations `confirmation.issue` issues for (platform 0016). Later Tasks add theirs here and a preview below. */
export const confirmationOperationSchema = z.enum([
  "dataset.destroy",
  "zvol.destroy",
  "zvol.resize",
  "disk.wipe",
  "pool.destroy",
  "pool.replaceMirrorDisk",
  "partition.clearDestroyedPool",
]);
export type ConfirmationOperation = z.infer<typeof confirmationOperationSchema>;

/** The target each confirmed operation takes, keyed by operation. */
export const confirmationRequestSchema = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("dataset.destroy"), target: datasetNameSchema }),
  z.strictObject({ operation: z.literal("zvol.destroy"), target: datasetNameSchema }),
  /** A shrink only: a confirmation for a grow or the same size is refused (devices 0010). */
  z.strictObject({ operation: z.literal("zvol.resize"), target: datasetNameSchema, sizeBytes: zvolSizeBytesSchema }),
  /** A USB disk by its bus id. */
  z.strictObject({ operation: z.literal("disk.wipe"), target: busIdSchema }),
  z.strictObject({ operation: z.literal("pool.destroy"), target: poolNameSchema }),
  /** The pool, the leaf that leaves by its vdev GUID, and the USB disk being prepared that takes its place. */
  z.strictObject({ operation: z.literal("pool.replaceMirrorDisk"), target: poolNameSchema, member: vdevGuidSchema, busId: busIdSchema }),
  /** A stored Disk's USB device by its bus id, and the Partition holding a destroyed pool's label by its number. */
  z.strictObject({
    operation: z.literal("partition.clearDestroyedPool"),
    target: busIdSchema,
    partition: z.number().int().positive().max(MAX_GPT_PARTITION_NUMBER),
  }),
]);
export type ConfirmationRequestArguments = z.infer<typeof confirmationRequestSchema>;

export const datasetDestroyPreviewSchema = z.strictObject({
  operation: z.literal("dataset.destroy"),
  dataset: z.string(),
  goes: destroyGoesSchema,
  reclaimBytes: z.number().nonnegative(),
});
export type DatasetDestroyPreview = z.infer<typeof datasetDestroyPreviewSchema>;

export const zvolDestroyPreviewSchema = z.strictObject({
  operation: z.literal("zvol.destroy"),
  zvol: z.string(),
  /** The zvol's snapshots, by full name, which go with it. */
  snapshots: z.array(z.string()).readonly(),
  reclaimBytes: z.number().nonnegative(),
});
export type ZvolDestroyPreview = z.infer<typeof zvolDestroyPreviewSchema>;

export const zvolResizePreviewSchema = z.strictObject({
  operation: z.literal("zvol.resize"),
  zvol: z.string(),
  sizeBytesNow: z.number().int().nonnegative(),
  sizeBytesAfter: z.number().int().nonnegative(),
  /** The bytes past the new size, whose data is lost. */
  bytesLost: z.number().int().nonnegative(),
});
export type ZvolResizePreview = z.infer<typeof zvolResizePreviewSchema>;

export const diskWipePreviewSchema = z.strictObject({
  operation: z.literal("disk.wipe"),
  ...wipedDiskSchema.shape,
  /** The USB product name, the phrase when the disk has no model. */
  product: z.string(),
  goes: wipeGoesSchema,
});
export type DiskWipePreview = z.infer<typeof diskWipePreviewSchema>;

export const poolDestroyPreviewSchema = z.strictObject({
  operation: z.literal("pool.destroy"),
  pool: z.string(),
  guid: z.string(),
  sizeBytes: z.number().nonnegative(),
  allocatedBytes: z.number().nonnegative(),
  /** Its disks, each by its model, else its USB product name, else its bus id: the helper doesn't know a Disk's label. */
  disks: z.array(z.string()).readonly(),
  datasets: z.number().int().nonnegative(),
  zvols: z.number().int().nonnegative(),
  snapshots: z.number().int().nonnegative(),
});
export type PoolDestroyPreview = z.infer<typeof poolDestroyPreviewSchema>;

export const mirrorDiskReplacePreviewSchema = z.strictObject({
  operation: z.literal("pool.replaceMirrorDisk"),
  pool: z.string(),
  guid: z.string(),
  /**
   * The side that leaves: its vdev GUID, and its disk by its model, else its USB product name, else its bus id, as
   * `pool.destroy` names disks; `disk` is null for a missing side.
   */
  leaving: z.strictObject({ vdevGuid: z.string(), disk: z.string().nullable() }),
  /** The disk being prepared that takes its place. */
  newDisk: wipedDiskSchema,
});
export type MirrorDiskReplacePreview = z.infer<typeof mirrorDiskReplacePreviewSchema>;

export const partitionClearPreviewSchema = z.strictObject({
  operation: z.literal("partition.clearDestroyedPool"),
  busId: z.string(),
  fingerprint: z.string(),
  /** The disk by its model, else its USB product name, else its bus id, as `pool.destroy` names disks. */
  disk: z.string(),
  partition: z.strictObject({ number: z.number().int().positive(), uuid: z.string(), sizeBytes: z.number().int().nonnegative() }),
  /** The pool whose label is cleared, as the label names it; its name is the phrase. */
  oldPool: destroyedPoolSchema,
});
export type PartitionClearPreview = z.infer<typeof partitionClearPreviewSchema>;

/** What the helper shows of a confirmed operation's target, keyed by operation. */
export const confirmationPreviewSchema = z.discriminatedUnion("operation", [
  datasetDestroyPreviewSchema,
  zvolDestroyPreviewSchema,
  zvolResizePreviewSchema,
  diskWipePreviewSchema,
  poolDestroyPreviewSchema,
  mirrorDiskReplacePreviewSchema,
  partitionClearPreviewSchema,
]);
export type ConfirmationPreview = z.infer<typeof confirmationPreviewSchema>;

export const issuedConfirmationSchema = z.strictObject({
  confirmationId: z.uuid(),
  phrase: z.string(),
  preview: confirmationPreviewSchema,
  expiresAt: z.iso.datetime(),
});
export type IssuedConfirmationResult = z.infer<typeof issuedConfirmationSchema>;

const snapshotSchema = z.strictObject({
  fullName: z.string(),
  dataset: z.string(),
  name: z.string(),
  createdAtEpochSeconds: z.number(),
  usedBytes: z.number(),
  referencedBytes: z.number(),
  holdCount: z.number(),
  label: z.string().nullable(),
});

const snapshotHoldSchema = z.strictObject({
  snapshot: z.string(),
  tag: z.string(),
  createdAt: z.string(),
});

const destroyResultSchema = z.strictObject({
  dataset: z.string(),
  name: z.string(),
  ok: z.boolean(),
  message: z.string().nullable(),
  reason: z
    .enum(["busy", "dependent-clones", "exists", "held", "no-such-hold", "not-found", "in-use-elsewhere", "read-only", "unknown"])
    .nullable(),
  candidates: z.array(z.string()),
  reclaimBytes: z.number(),
});

const rsyncExcludeSchema = z
  .string()
  .max(MAX_EXCLUDE_LENGTH)
  .refine((pattern) => !/[\0\n]/.test(pattern), { message: "Must not contain NUL or a newline" });

/** Every protocol 2 operation, the helper's whole allow-list. The rules behind each are in docs/platform/helper-spec.md. */
export const helperOperations = {
  "helper.status": operation(
    "unary",
    false,
    noArguments,
    z.strictObject({
      version: z.string(),
      protocol: z.literal(HELPER_PROTOCOL_VERSION),
      keyPresent: z.boolean(),
      runs: z.number().int().nonnegative(),
    }),
  ),

  "usb.list": operation("unary", false, noArguments, z.strictObject({ devices: z.array(usbDeviceSchema) })),
  "usb.status": operation("unary", false, busId, z.strictObject({ status: z.enum(["bound", "unbound", "absent"]) })),
  "usb.bind": operation("unary", true, busId, nothing),
  "usb.unbind": operation("unary", true, busId, nothing),
  /** Takes a bus ID, never a device path: the helper finds the device's own block devices itself (helper spec, usb.spinDown). */
  "usb.spinDown": operation("unary", true, busId, nothing),
  /**
   * Reads only: the disk's layout, whether it is being prepared, and the pools this preparation created on it. Refused
   * as `disk.wipe` is for a system or in-use disk, the created pools aside (helper spec, disk.readLayout).
   */
  "disk.readLayout": operation(
    "unary",
    false,
    busId,
    z.strictObject({ layout: hostDiskLayoutSchema, beingPrepared: z.boolean(), createdPools: z.array(createdPoolSchema) }),
  ),
  /**
   * Clears ZFS labels, every signature and the partition table, after a typed confirmation; the disk is then being
   * prepared (platform 0016). Answers once the commands ran, `ok: false` with the host's message when they failed; a
   * refusal before any command is an error instead.
   */
  "disk.wipe": operation(
    "unary",
    true,
    z.strictObject({ busId: busIdSchema, confirmation: confirmationArgument.optional() }),
    z.strictObject({ ok: z.boolean(), message: z.string().nullable(), disk: wipedDiskSchema, goes: wipeGoesSchema }),
  ),
  /** A new GPT on a disk being prepared, every partition of the file system's type (helper spec, disk.writePartitionTable). */
  "disk.writePartitionTable": operation(
    "unary",
    true,
    z.strictObject({
      busId: busIdSchema,
      partitions: z
        .array(z.strictObject({ sizeBytes: newPartitionSizeSchema }))
        .min(1)
        .max(MAX_NEW_PARTITIONS),
    }),
    z.strictObject({ partitions: z.array(hostPartitionSchema) }),
  ),
  /**
   * Reads only: a stored Disk's layout and what each space holds for Add a pool (platform 0017). Refused for a disk
   * not behind USB, a system pool's disk and a disk that isn't stored; not for one whose pools are imported.
   */
  "disk.readPoolSpaces": operation(
    "unary",
    false,
    busId,
    z.strictObject({
      layout: hostDiskLayoutSchema,
      /** Why the disk offers no space at all; null when it may. */
      blocked: poolSpaceDiskBlockSchema.nullable(),
      /** Every free space and Partition, by start; empty when `blocked`. */
      spaces: z.array(hostPoolSpaceSchema),
    }),
  ),
  /**
   * One new Partition of the file system's type into a free space of a stored Disk's GPT, under the guard "a stored
   * Disk to add a pool to"; never `--clear` or `--force`. Checks after that every Partition that was there is
   * unchanged (helper spec, disk.addPartition).
   */
  "disk.addPartition": operation(
    "unary",
    true,
    z.strictObject({
      busId: busIdSchema,
      /** A free space's start, as `disk.readPoolSpaces` read it. */
      startBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
      sizeBytes: freeSpacePartitionSizeSchema,
    }),
    z.strictObject({ partition: hostPartitionSchema }),
  ),
  /**
   * Clears a destroyed pool's label from a stored Disk's Partition, after a typed confirmation of the old pool's name
   * as read from the label (platform 0017); never forced. Answers once the commands ran, `ok: false` with the host's
   * message when they failed; a refusal before any command is an error instead.
   */
  "partition.clearDestroyedPool": operation(
    "unary",
    true,
    z.strictObject({
      busId: busIdSchema,
      partition: z.number().int().positive().max(MAX_GPT_PARTITION_NUMBER),
      confirmation: confirmationArgument.optional(),
    }),
    z.strictObject({ ok: z.boolean(), message: z.string().nullable(), cleared: destroyedPoolSchema }),
  ),
  /** Takes a bus ID like usb.spinDown; reads only, so it never wakes or changes the disk (helper spec, disk.readHealth). */
  "disk.readHealth": operation("unary", false, busId, smartReadingSchema),

  "pool.listImportable": operation("unary", false, noArguments, z.strictObject({ pools: z.array(importablePoolSchema) })),
  "pool.listImported": operation("unary", false, noArguments, z.strictObject({ pools: z.array(importedPoolSchema) })),
  "zfs.version": operation(
    "unary",
    false,
    noArguments,
    z.strictObject({ major: z.number(), minor: z.number(), patch: z.number(), raw: z.string() }),
  ),
  "pool.import": operation("unary", true, guid, nothing),
  /**
   * A Single pool on a Partition or the Whole disk of a disk being prepared, or with `storedDisk` on an empty
   * Partition of a stored Disk (platform 0017); never `-f` (helper spec, pool.create).
   */
  "pool.create": operation(
    "unary",
    true,
    z.strictObject({ name: newPoolNameSchema, device: poolDeviceSchema, storedDisk: z.literal(true).optional() }),
    z.strictObject({ pool: importedPoolSchema }),
  ),
  /**
   * `zpool destroy`, never `-f`, after a typed confirmation (platform 0016). Answers once the command ran, `ok: false`
   * with the host's message when it failed; a refusal before any command is an error instead.
   */
  "pool.destroy": operation(
    "unary",
    true,
    z.strictObject({ pool: poolNameSchema, confirmation: confirmationArgument.optional() }),
    z.strictObject({ ok: z.boolean(), message: z.string().nullable(), guid: z.string() }),
  ),
  /**
   * `zpool attach` of a Whole disk being prepared to the only leaf of an imported Single pool, making it a two-way
   * mirror; never `-f` (helper spec, pool.attachMirrorDisk). Answers the new leaf's vdev GUID.
   */
  "pool.attachMirrorDisk": operation(
    "unary",
    true,
    z.strictObject({ pool: poolNameSchema, member: vdevGuidSchema, device: mirrorDiskDeviceSchema }),
    z.strictObject({ vdevGuid: z.string() }),
  ),
  /**
   * `zpool replace` of a present or missing leaf of an imported two-way mirror with a Whole disk being prepared, after
   * a typed confirmation (platform 0016); never `-f`. Answers once the command ran, `ok: false` with the host's
   * message when it failed (`vdevGuid` null then); a refusal before any command is an error instead.
   */
  "pool.replaceMirrorDisk": operation(
    "unary",
    true,
    z.strictObject({
      pool: poolNameSchema,
      member: vdevGuidSchema,
      device: mirrorDiskDeviceSchema,
      confirmation: confirmationArgument.optional(),
    }),
    z.strictObject({ ok: z.boolean(), message: z.string().nullable(), vdevGuid: z.string().nullable() }),
  ),
  "pool.importForce": operation("unary", true, guid, nothing),
  /**
   * `zpool import -o readonly=on`, never `-f`, of a stored two-way Mirror with only one stored side present and the
   * other absent (helper spec, pool.importReadOnly; devices 0012).
   */
  "pool.importReadOnly": operation("unary", true, guid, nothing),
  "pool.export": operation("unary", true, pool, nothing),
  /** Reads only, so it never wakes a disk; an imported pool only (helper spec, pool.status). */
  "pool.status": operation("unary", false, pool, z.strictObject({ status: hostPoolStatusSchema })),
  /** Starting a running scrub and stopping none both succeed (helper spec, pool.scrub). */
  "pool.scrub": operation("unary", true, z.strictObject({ pool: poolNameSchema, action: z.enum(["start", "stop"]) }), nothing),

  "dataset.list": operation("unary", false, pool, z.strictObject({ datasets: z.array(datasetSchema) })),
  "zfs.listSnapshots": operation("unary", false, pool, z.strictObject({ snapshots: z.array(snapshotSchema) })),
  "zfs.listHolds": operation("unary", false, datasetSnapshot, z.strictObject({ holds: z.array(snapshotHoldSchema) })),
  "dataset.mount": operation("unary", true, z.strictObject({ dataset: datasetNameSchema }), nothing),
  "dataset.unmount": operation("unary", true, z.strictObject({ dataset: datasetNameSchema }), nothing),
  /** A filesystem with the given properties and every other one inherited; never `-p` (helper spec, dataset.create). */
  "dataset.create": operation(
    "unary",
    true,
    z.strictObject({ dataset: datasetNameSchema, properties: newDatasetPropertiesSchema.optional() }),
    nothing,
  ),
  /** A known dataset or zvol; read-only (helper spec, dataset.getProperties). */
  "dataset.getProperties": operation(
    "unary",
    false,
    z.strictObject({ dataset: datasetNameSchema }),
    z.strictObject({ properties: datasetPropertiesSchema, compressionAlgorithms: z.array(z.string()) }),
  ),
  /** Sets each value with `zfs set`, drops each `"inherit"` with `zfs inherit`; locked (helper spec, dataset.setProperties). */
  "dataset.setProperties": operation(
    "unary",
    true,
    z.strictObject({ dataset: datasetNameSchema, changes: someDatasetPropertyChangesSchema }),
    nothing,
  ),
  /** Inside its pool only; never `-f`, `-r` or `-p` (helper spec, dataset.rename). */
  "dataset.rename": operation("unary", true, z.strictObject({ dataset: datasetNameSchema, newName: datasetNameSchema }), nothing),
  /**
   * `zfs destroy -r`, after a typed confirmation (platform 0016). Answers once the command ran, `ok: false` with the
   * host's message when it failed; a refusal before any command is an error instead.
   */
  "dataset.destroy": operation(
    "unary",
    true,
    z.strictObject({ dataset: datasetNameSchema, confirmation: confirmationArgument.optional() }),
    z.strictObject({ ok: z.boolean(), message: z.string().nullable(), goes: destroyGoesSchema, reclaimBytes: z.number().nonnegative() }),
  ),
  /** A zvol inside a known filesystem; never `-p` or `-b`, `-s` when sparse (helper spec, zvol.create). */
  "zvol.create": operation(
    "unary",
    true,
    z.strictObject({ zvol: datasetNameSchema, sizeBytes: zvolSizeBytesSchema, sparse: z.boolean() }),
    nothing,
  ),
  /**
   * `zfs set volsize`; a shrink needs a typed confirmation, a grow none (devices 0010). Answers once the command ran,
   * `ok: false` with the host's message when it failed; a refusal before any command is an error instead.
   */
  "zvol.resize": operation(
    "unary",
    true,
    z.strictObject({ zvol: datasetNameSchema, sizeBytes: zvolSizeBytesSchema, confirmation: confirmationArgument.optional() }),
    z.strictObject({
      ok: z.boolean(),
      message: z.string().nullable(),
      sizeBytesBefore: z.number().int().nonnegative(),
      sizeBytesAfter: z.number().int().nonnegative(),
    }),
  ),
  /** `zfs destroy -r` of a zvol and its snapshots, after a typed confirmation; answers as `dataset.destroy`. */
  "zvol.destroy": operation(
    "unary",
    true,
    z.strictObject({ zvol: datasetNameSchema, confirmation: confirmationArgument.optional() }),
    z.strictObject({ ok: z.boolean(), message: z.string().nullable(), goes: destroyGoesSchema, reclaimBytes: z.number().nonnegative() }),
  ),
  /** Runs the operation's target checks and a dry run, then issues a confirmation with its preview (platform 0016). */
  "confirmation.issue": operation("unary", false, confirmationRequestSchema, issuedConfirmationSchema),
  "zfs.snapshot": operation(
    "unary",
    true,
    // Always recursive below the dataset (snapshots 0005).
    z.strictObject({ dataset: datasetNameSchema, name: newSnapshotNameSchema, label: snapshotLabelSchema.optional() }),
    nothing,
  ),
  // Never `-r`: one `dataset@name` each.
  "zfs.hold": operation("unary", true, datasetSnapshot, nothing),
  "zfs.release": operation("unary", true, datasetSnapshot, nothing),
  "zfs.destroySnapshots": operation(
    "unary",
    true,
    // Every target's dataset is on one pool; one `zfs destroy` per target, never `-r` or `-R`.
    z.strictObject({ targets: z.array(datasetSnapshot).min(1).max(MAX_DESTROY_NAMES), dryRun: z.boolean() }),
    // Both modes answer this shape; totalReclaimBytes is null for a real destroy, and for a dry run where no name passed.
    z.strictObject({ results: z.array(destroyResultSchema), totalReclaimBytes: z.number().nullable() }),
  ),

  "smb.mount": operation(
    "unary",
    true,
    z.strictObject({ shareId: uuidSchema, mountId: uuidSchema }),
    z.strictObject({ mountPoint: z.string() }),
  ),
  "smb.unmount": operation("unary", true, mountId, nothing),
  "smb.isMounted": operation("unary", false, mountId, z.strictObject({ mounted: z.boolean() })),

  "rsync.start": operation(
    "run",
    true,
    z.strictObject({
      mountId: uuidSchema,
      sourceSubpath: relativePathSchema,
      pool: poolNameSchema,
      destinationPath: relativePathSchema,
      mirror: z.boolean(),
      excludes: z.array(rsyncExcludeSchema).max(MAX_RSYNC_EXCLUDES),
      dryRun: z.boolean(),
    }),
    rsyncRunResultSchema,
  ),
  "rsync.attach": operation(
    "run",
    false,
    z.strictObject({ handle: z.uuid(), afterSeq: z.number().int().nonnegative().optional() }),
    rsyncRunResultSchema,
  ),
  "rsync.cancel": operation("unary", true, z.strictObject({ handle: z.uuid() }), nothing),
  "rsync.list": operation("unary", false, noArguments, z.strictObject({ runs: z.array(rsyncRunSummarySchema) })),

  "files.list": operation("entries", false, z.strictObject(fileTarget), fileEntrySchema),
  "files.stat": operation("unary", false, z.strictObject(fileTarget), z.strictObject({ entry: fileEntrySchema })),
  "files.read": operation("file", false, z.strictObject({ ...fileTarget, range: fileRangeRequestSchema.optional() }), fileHeaderSchema),

  "secrets.encrypt": operation(
    "unary",
    false,
    z.strictObject({
      shareId: uuidSchema,
      address: z.string().min(1).max(1024),
      username: z.string().max(256),
      plaintext: z.string().min(1),
    }),
    z.strictObject({ ciphertext: z.string() }),
  ),
} as const satisfies Record<string, OperationDefinition>;

export type HelperOperations = typeof helperOperations;
export type HelperOperationName = keyof HelperOperations;

export type HelperOperationsOfKind<Kind extends HelperOperationKind> = {
  [Name in HelperOperationName]: HelperOperations[Name]["kind"] extends Kind ? Name : never;
}[HelperOperationName];

export type HelperArguments<Name extends HelperOperationName> = z.input<HelperOperations[Name]["arguments"]>;
export type HelperResult<Name extends HelperOperationName> = z.output<HelperOperations[Name]["result"]>;

export function isHelperOperation(name: string): name is HelperOperationName {
  return Object.hasOwn(helperOperations, name);
}
