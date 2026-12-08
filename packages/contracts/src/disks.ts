import { z } from "zod";
import { confirmationArgument } from "./helper/confirmation.ts";
import { poolSpaceBlockSchema } from "./pool-addition.ts";
import { smartReportSchema } from "./smart.ts";

/**
 * How a stream behaves (platform 0011):
 * - `full-state`: one snapshot per entity when a client connects, then a change event each; no event ids, no replay.
 * - `progress`: ids that map to a stored log position; a reconnecting client resumes from `Last-Event-ID`.
 */
export const streamKindSchema = z.enum(["full-state", "progress"]);

export type StreamKind = z.infer<typeof streamKindSchema>;

/** The longest a wake waits for the pool (devices 0002, 0007). */
export const WAKE_LIMIT_MS = 90_000;

export const diskLabelSchema = z.string().trim().min(1).max(60);

export const powerStateSchema = z.enum(["asleep", "waking", "awake", "going-to-sleep", "not-found"]);

export type PowerState = z.infer<typeof powerStateSchema>;

export const wakeStepSchema = z.enum(["finding", "powering-on", "waiting-for-pool", "importing", "mounting"]);

export type WakeStep = z.infer<typeof wakeStepSchema>;

export const sleepStepSchema = z.enum(["unmounting", "exporting", "spinning-down", "powering-down"]);

export type SleepStep = z.infer<typeof sleepStepSchema>;

export const diskProgressSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("waking"),
    step: wakeStepSchema,
    /** ISO UTC. */
    startedAt: z.iso.datetime(),
    limitMs: z.number().int().positive(),
  }),
  z.strictObject({ kind: z.literal("going-to-sleep"), step: sleepStepSchema }),
]);

export type DiskProgress = z.infer<typeof diskProgressSchema>;

export const diskProblemCodes = [
  "not-ready",
  "pool-in-use-elsewhere",
  "export-failed",
  "which-disk",
  "not-found",
  "locked",
  "helper-unavailable",
  "failed",
  "may-be-spinning",
  "unsupported-layout",
  "pool-degraded",
  "pool-incomplete",
  "stale-mirror-disk",
  "unknown-member",
] as const;

export const diskProblemCodeSchema = z.enum(diskProblemCodes);

export type DiskProblemCode = z.infer<typeof diskProblemCodeSchema>;

/**
 * A Disk's or a Pool's problem (devices 0006). A Disk keeps those about power and identity; a Pool those about the
 * pool (`pool-in-use-elsewhere`, `export-failed`, `locked`, `unsupported-layout`, and those of a Mirror (devices 0007):
 * `pool-degraded`, `pool-incomplete`, `stale-mirror-disk`, `unknown-member`); `failed` sits on whichever the failed
 * operation acted on.
 */
export const diskProblemSchema = z.strictObject({
  code: diskProblemCodeSchema,
  message: z.string(),
  /** ISO UTC; when it was found. */
  at: z.iso.datetime(),
});

export type DiskProblem = z.infer<typeof diskProblemSchema>;

/**
 * A lease holds a Pool, and so keeps its Disks awake (devices 0007). `hand` is "Woken by hand"; `restart` is what the
 * server takes for a Pool it finds imported after a restart; `upkeep` is held while a scrub or resilver runs.
 */
export const leaseKindSchema = z.enum(["run", "browse", "hand", "restart", "upkeep"]);

export type LeaseKind = z.infer<typeof leaseKindSchema>;

export const diskLeaseSchema = z.strictObject({
  id: z.string(),
  kind: leaseKindSchema,
  /** The run id, browse session id, a fixed word for `hand` and `restart`, or the scan's kind for `upkeep`. */
  holderId: z.string(),
  /** ISO UTC; null while the holder keeps it (a run). */
  expiresAt: z.iso.datetime().nullable(),
  keepAwake: z.boolean(),
});

export type DiskLease = z.infer<typeof diskLeaseSchema>;

/** A USB disk that fits a disk with no serial; the user confirms one (devices 0001). */
export const diskCandidateSchema = z.strictObject({
  busId: z.string(),
  model: z.string().nullable(),
  sizeBytes: z.number().nullable(),
  serial: z.string(),
});

export type DiskCandidate = z.infer<typeof diskCandidateSchema>;

export const diskSpaceSchema = z.strictObject({
  sizeBytes: z.number(),
  allocatedBytes: z.number(),
  /** ISO UTC; when the pool was last seen imported. */
  at: z.iso.datetime(),
});

export type DiskSpace = z.infer<typeof diskSpaceSchema>;

/**
 * A disk's overall health from its last SMART read (devices 0005): `good` is "Healthy", `warning` "Check soon",
 * `failing` "Replace soon", `unknown` a read that gave no SMART data.
 */
export const healthStatusSchema = z.enum(["good", "warning", "failing", "unknown"]);

export type HealthStatus = z.infer<typeof healthStatusSchema>;

/** At or above this temperature, in °C, the disk wears faster: Check soon (devices 0005). */
export const HEALTH_HOT_CELSIUS = 55;
/** At or above this share of its rated life used, in percent, an NVMe disk is near its end: Check soon (devices 0005). */
export const HEALTH_WORN_PERCENT = 90;

export const healthReasonCodes = [
  "smart-failed",
  "attribute-failing",
  "nvme-critical-warning",
  "reallocated-sectors",
  "pending-sectors",
  "uncorrectable-sectors",
  "self-test-failed",
  "hot",
  "worn",
] as const;

export const healthReasonCodeSchema = z.enum(healthReasonCodes);

export type HealthReasonCode = z.infer<typeof healthReasonCodeSchema>;

/** One plain reason for a status other than `good`. */
export const healthReasonSchema = z.strictObject({ code: healthReasonCodeSchema, message: z.string() });

export type HealthReason = z.infer<typeof healthReasonSchema>;

export const diskHealthSchema = z.strictObject({
  status: healthStatusSchema,
  /** Why the status is `warning` or `failing`, worst first; empty otherwise. */
  reasons: z.array(healthReasonSchema),
  /** ISO UTC; when the disk was read. */
  readAt: z.iso.datetime(),
  /** Why the read gave no SMART data; set with `unknown` only. */
  unavailableReason: z.string().nullable(),
  /** The disk's last report; null with `unknown`. */
  report: smartReportSchema.nullable(),
});

export type DiskHealth = z.infer<typeof diskHealthSchema>;

export const poolLayoutSchema = z.enum(["single", "mirror"]);

export type PoolLayout = z.infer<typeof poolLayoutSchema>;

/** One of the Pool's disks (devices 0006): the Disk and the Partition or Whole disk it uses. */
export const poolMemberSchema = z.strictObject({
  /** Null while the member's Disk isn't added. */
  diskId: z.string().nullable(),
  diskLabel: z.string().nullable(),
  /** The Partition's GPT unique id; null for a Whole disk, and until the first wake reads it. */
  partitionUuid: z.string().nullable(),
  /** The Partition's number on the Disk, read-only, shown as "Partition 2"; null for a Whole disk, and until the first wake reads it. */
  partitionNumber: z.number().int().positive().nullable(),
  /** Null until the first wake reads it. */
  wholeDisk: z.boolean().nullable(),
  /** The ZFS vdev GUID of the member; null until the first wake reads it. */
  vdevGuid: z.string().nullable(),
  /** ISO UTC; set when the Pool was imported without this member, until a resilver brings it back in step (devices 0007). */
  missingSince: z.iso.datetime().nullable(),
});

export type PoolMember = z.infer<typeof poolMemberSchema>;

/**
 * Whether the Pool is imported now, and `degraded` when imported with a Mirror member missing, from the imported
 * listing's health; the live state is never stored (devices 0007).
 */
export const poolStateSchema = z.enum(["not-imported", "imported", "degraded"]);

export type PoolState = z.infer<typeof poolStateSchema>;

export const poolScanKindSchema = z.enum(["scrub", "resilver"]);

export type PoolScanKind = z.infer<typeof poolScanKindSchema>;

/** The scrub or resilver running on an imported Pool, as its last status read showed it. */
export const runningPoolScanSchema = z.strictObject({
  kind: poolScanKindSchema,
  /** From 0 to 1. */
  progress: z.number().min(0).max(1),
  /** ISO UTC. */
  startedAt: z.iso.datetime(),
});

export type RunningPoolScan = z.infer<typeof runningPoolScanSchema>;

/** A Pool open read-only: its stale side imported with `readonly=on`, nothing written to it (devices 0012). */
export const poolReadOnlySchema = z.strictObject({
  /** The other side's Disk is found now: Close and wake exports the Pool and wakes it whole, so it resilvers. */
  otherDiskFound: z.boolean(),
});

export type PoolReadOnly = z.infer<typeof poolReadOnlySchema>;

export const poolSummarySchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  guid: z.string(),
  layout: poolLayoutSchema,
  members: z.array(poolMemberSchema),
  state: poolStateSchema,
  /** The Pool's own problem. */
  problem: diskProblemSchema.nullable(),
  space: diskSpaceSchema.nullable(),
  leases: z.array(diskLeaseSchema),
  /** The scrub or resilver running now; null when none runs or the Pool isn't imported. */
  scan: runningPoolScanSchema.nullable(),
  /** Imported read-only, as the host lists it (devices 0012); null when it isn't. */
  readOnly: poolReadOnlySchema.nullable(),
});

export type PoolSummary = z.infer<typeof poolSummarySchema>;

/** Why Destroy pool is refused now (devices 0011), in the order the server checks them. */
export const poolDestroyBlockSchema = z.enum(["asleep", "read-only", "has-jobs", "run-active"]);

export type PoolDestroyBlock = z.infer<typeof poolDestroyBlockSchema>;

/** A Disk as Destroy pool names it. */
export const destroyedPoolDiskSchema = z.strictObject({ id: z.string(), label: z.string() });

export type DestroyedPoolDisk = z.infer<typeof destroyedPoolDiskSchema>;

/** What the Destroy pool card shows (devices 0011). */
export const poolDestroyViewSchema = z.strictObject({
  /** Why it can't be destroyed now; null when it can. */
  blocked: poolDestroyBlockSchema.nullable(),
  /** The Pool's sync jobs, which must be deleted or moved first. */
  jobCount: z.number().int().nonnegative(),
  /** The Pool's Disks that hold no other Pool, so NotLost forgets them with it. */
  disksForgotten: z.array(destroyedPoolDiskSchema),
});

export type PoolDestroyView = z.infer<typeof poolDestroyViewSchema>;

export const poolDetailSchema = poolSummarySchema.extend({
  /** ISO UTC; when the Pool was first stored. */
  createdAt: z.iso.datetime(),
  destroy: poolDestroyViewSchema,
});

export type PoolDetail = z.infer<typeof poolDetailSchema>;

/** A Pool's or one of its disks' state, in ZFS's words (platform 0015). */
export const poolHealthStateSchema = z.enum(["online", "degraded", "faulted", "offline", "unavailable", "removed", "suspended"]);

export type PoolHealthState = z.infer<typeof poolHealthStateSchema>;

/** One of an imported Pool's disks, as its status shows it. */
export const poolStatusMemberSchema = z.strictObject({
  vdevGuid: z.string(),
  /** The Disk whose stored member has this vdev GUID; null when none matches. */
  diskId: z.string().nullable(),
  diskLabel: z.string().nullable(),
  /** The kernel name of the disk holding it, such as `sdb`; null when it is missing. */
  device: z.string().nullable(),
  state: poolHealthStateSchema,
  readErrors: z.number().int().nonnegative(),
  writeErrors: z.number().int().nonnegative(),
  checksumErrors: z.number().int().nonnegative(),
  /** ISO UTC; the stored member's `missingSince`, null when none matches or it isn't missing. */
  missingSince: z.iso.datetime().nullable(),
  /** While a replace resilvers: `old` for the side that leaves once it ends, `new` for the disk taking its place. */
  replacing: z.enum(["old", "new"]).nullable(),
});

export type PoolStatusMember = z.infer<typeof poolStatusMemberSchema>;

/** The last or running scrub or resilver. */
export const poolScanSchema = z.strictObject({
  kind: poolScanKindSchema,
  state: z.enum(["running", "finished", "canceled"]),
  /** From 0 to 1; 1 once finished. */
  progress: z.number().min(0).max(1),
  /** ISO UTC. */
  startedAt: z.iso.datetime(),
  /** ISO UTC; null while running. */
  finishedAt: z.iso.datetime().nullable(),
  bytesRepaired: z.number().nonnegative(),
  errors: z.number().int().nonnegative(),
});

export type PoolScan = z.infer<typeof poolScanSchema>;

export const poolStatusViewSchema = z.strictObject({
  state: poolHealthStateSchema,
  members: z.array(poolStatusMemberSchema),
  /** Null when the Pool was never scrubbed or resilvered. */
  scan: poolScanSchema.nullable(),
  /** The count of damaged files. */
  dataErrors: z.number().int().nonnegative(),
  /** The host's own explanation, or null. */
  message: z.string().nullable(),
  /** ISO UTC; when the status was read. */
  readAt: z.iso.datetime(),
});

export type PoolStatusView = z.infer<typeof poolStatusViewSchema>;

export const diskStateSchema = z.strictObject({
  diskId: z.string(),
  power: powerStateSchema,
  /** Whether the Disk's Pool is imported; false for a disk that is bound but whose pool is not (devices 0002). */
  poolImported: z.boolean(),
  /** Set while an operation runs. */
  progress: diskProgressSchema.nullable(),
  /** The Disk's own problem, else its Pool's (devices 0006). */
  problem: diskProblemSchema.nullable(),
  /** The leases on its Pools: each keeps the Disk awake (devices 0007). */
  leases: z.array(diskLeaseSchema),
  /** Filled with the problem `which-disk`. */
  candidates: z.array(diskCandidateSchema),
  /** The space of the Disk's Pool. */
  space: diskSpaceSchema.nullable(),
  /** The last SMART read, kept while the disk sleeps; null until the disk is first read. */
  health: diskHealthSchema.nullable(),
});

export type DiskState = z.infer<typeof diskStateSchema>;

export const diskSummarySchema = z.strictObject({
  id: z.string(),
  label: z.string(),
  model: z.string().nullable(),
  /** The name of the Disk's Pool. */
  poolName: z.string().nullable(),
  state: diskStateSchema,
  /** The Pools with a member on the Disk. */
  pools: z.array(poolSummarySchema),
});

export type DiskSummary = z.infer<typeof diskSummarySchema>;

/** Why Remove disk is refused now (devices 0013), in the order the server checks them. */
export const diskRemoveBlockSchema = z.enum([
  "has-jobs",
  "run-active",
  "scrub-running",
  "resilvering",
  "read-only",
  "last-good-side",
  "side-unknown",
  "busy",
]);

export type DiskRemoveBlock = z.infer<typeof diskRemoveBlockSchema>;

/** A Pool as Remove disk names it. */
export const removedDiskPoolSchema = z.strictObject({ id: z.string(), name: z.string() });

export type RemovedDiskPool = z.infer<typeof removedDiskPoolSchema>;

/** What the Remove disk card and its dialog show (devices 0013). */
export const diskRemoveViewSchema = z.strictObject({
  /** Why it can't be removed now; null when it can. */
  blocked: diskRemoveBlockSchema.nullable(),
  /** The Pools only on this Disk, which go from NotLost with their retention, each with its sync jobs to delete or move first. */
  poolsRemoved: z.array(removedDiskPoolSchema.extend({ jobCount: z.number().int().nonnegative() })),
  /**
   * The Mirrors whose other side is on another added Disk: they stay, and wake degraded from it. `sideUnknown`: its member
   * on this Disk has no vdev GUID yet, so Add disk couldn't link it again (`side-unknown`).
   */
  poolsKept: z.array(removedDiskPoolSchema.extend({ sideUnknown: z.boolean() })),
  /** The sync jobs of the Pools that go, which must be deleted or moved first. */
  jobCount: z.number().int().nonnegative(),
});

export type DiskRemoveView = z.infer<typeof diskRemoveViewSchema>;

export const diskDetailSchema = diskSummarySchema.extend({
  /** The GUID of the Disk's Pool. */
  poolGuid: z.string().nullable(),
  usbVendor: z.string(),
  usbProduct: z.string(),
  usbSerial: z.string(),
  /** `vendor:product:serial` (devices 0001). */
  fingerprint: z.string(),
  usbPort: z.string(),
  sizeBytes: z.number().nullable(),
  sleepWhenIdle: z.boolean(),
  /** Whether sleep sends the disk a standby command before it is powered down (devices 0002). */
  spinDownOnSleep: z.boolean(),
  /** ISO UTC. */
  lastWokenAt: z.iso.datetime().nullable(),
  remove: diskRemoveViewSchema,
});

export type DiskDetail = z.infer<typeof diskDetailSchema>;

export const diskIdParamsSchema = z.strictObject({ diskId: z.string().min(1) });

export const poolIdParamsSchema = z.strictObject({ poolId: z.string().min(1) });

export const diskListSchema = z.strictObject({ disks: z.array(diskSummarySchema) });

export type DiskList = z.infer<typeof diskListSchema>;

/** `GET /api/disks` */
export const listDisksRoute = { method: "GET", path: "/api/disks", response: diskListSchema } as const;

/** `GET /api/disks/:diskId`; 404 `not-found`. */
export const getDiskRoute = { method: "GET", path: "/api/disks/:diskId", response: diskDetailSchema } as const;

/** A partition on the Disk as the host reads it, and the Pool whose member it is. */
export const diskLayoutPartitionSchema = z.strictObject({
  number: z.number().int().positive(),
  sizeBytes: z.number().int().nonnegative(),
  poolId: z.string().nullable(),
});

export type DiskLayoutPartition = z.infer<typeof diskLayoutPartitionSchema>;

/** Why a Disk's layout wasn't read: it isn't awake, isn't plugged in, or the host couldn't read it. */
export const diskLayoutUnreadReasonSchema = z.enum(["asleep", "not-found", "unreadable"]);

export type DiskLayoutUnreadReason = z.infer<typeof diskLayoutUnreadReasonSchema>;

/**
 * A Disk's partitions and the Pool on each, read from the host only while the Disk is awake (reading
 * would wake it). `wholeDiskPoolId` is the Pool using the Whole disk, with no partitions of its own.
 * `addPool` is why Add a pool offers nothing on this Disk, null when it offers a space (platform 0017). An unread
 * layout's `message` is the helper's or host's reason in words, set only for `unreadable` and null when none is known.
 */
export const diskLayoutSchema = z.discriminatedUnion("read", [
  z.strictObject({
    read: z.literal(true),
    sizeBytes: z.number().int().nonnegative(),
    partitions: z.array(diskLayoutPartitionSchema),
    wholeDiskPoolId: z.string().nullable(),
    addPool: poolSpaceBlockSchema.nullable(),
  }),
  z.strictObject({ read: z.literal(false), reason: diskLayoutUnreadReasonSchema, message: z.string().nullable() }),
]);

export type DiskLayout = z.infer<typeof diskLayoutSchema>;

/** `GET /api/disks/:diskId/layout`; 404 `not-found` for an unknown Disk. */
export const getDiskLayoutRoute = { method: "GET", path: "/api/disks/:diskId/layout", response: diskLayoutSchema } as const;

export const updateDiskBodySchema = z.strictObject({
  label: z.string().optional(),
  sleepWhenIdle: z.boolean().optional(),
  spinDownOnSleep: z.boolean().optional(),
});

export type UpdateDiskBody = z.infer<typeof updateDiskBodySchema>;

/** `PATCH /api/disks/:diskId`; 400 `label-missing`, 409 `label-in-use`. */
export const updateDiskRoute = {
  method: "PATCH",
  path: "/api/disks/:diskId",
  body: updateDiskBodySchema,
  response: diskDetailSchema,
} as const;

export const usbDiskSchema = z.strictObject({
  busId: z.string(),
  vendor: z.string(),
  product: z.string(),
  serial: z.string(),
  model: z.string().nullable(),
  sizeBytes: z.number().nullable(),
  bound: z.boolean(),
  /** The label of the disk it is already added as. */
  addedAs: z.string().nullable(),
});

export type UsbDiskListing = z.infer<typeof usbDiskSchema>;

/** `GET /api/usb-disks`: the USB disks the host sees. */
export const listUsbDisksRoute = {
  method: "GET",
  path: "/api/usb-disks",
  response: z.strictObject({ devices: z.array(usbDiskSchema) }),
} as const;

export const additionStepSchema = z.enum(["powering-on", "waiting-for-pool", "finding-pool"]);

export type AdditionStep = z.infer<typeof additionStepSchema>;

export const additionRefusalCodes = [
  "no-pool",
  "unsupported-layout",
  "pool-already-added",
  "pool-mismatch",
  "already-added",
  "not-listed",
  "helper-unavailable",
  "failed",
] as const;

export const additionRefusalCodeSchema = z.enum(additionRefusalCodes);

export type AdditionRefusalCode = z.infer<typeof additionRefusalCodeSchema>;

/** A pool Add disk found on the disk, listed for the user to confirm before anything is saved (devices 0006). */
export const foundPoolSchema = z.strictObject({
  name: z.string(),
  guid: z.string(),
  layout: poolLayoutSchema,
  /** The member on this disk: a Whole disk, or the Partition with this GPT unique id and number; null when its label couldn't be read. */
  wholeDisk: z.boolean().nullable(),
  partitionUuid: z.string().nullable(),
  partitionNumber: z.number().int().positive().nullable(),
  /** A Mirror's: the label of the added Disk its other side is on; null for a Single Pool or when it is on no added Disk. */
  mirroredWith: z.string().nullable(),
  /** A Mirror whose other side is on no added Disk: it is added as incomplete ("Its other disk isn't added yet"). */
  otherDiskNotAdded: z.boolean(),
});

export type FoundPool = z.infer<typeof foundPoolSchema>;

export const additionStatusSchema = z.enum(["running", "found", "added", "refused"]);

export type AdditionStatus = z.infer<typeof additionStatusSchema>;

/**
 * Add disk (devices 0006): `running` while the disk is read; `found` lists its pools and waits for the user's confirm,
 * with nothing saved yet; `added` once the Disk and every Pool are saved; `refused` with the reason.
 */
export const diskAdditionSchema = z.strictObject({
  additionId: z.string(),
  busId: z.string(),
  label: z.string(),
  status: additionStatusSchema,
  step: additionStepSchema.nullable(),
  /** Set once the Disk is added. */
  diskId: z.string().nullable(),
  /** The pools found on the disk, by name; set from `found` on. */
  pools: z.array(foundPoolSchema),
  /** Set when `status` is `refused`. */
  refusal: z.strictObject({ code: additionRefusalCodeSchema, message: z.string() }).nullable(),
});

export type DiskAddition = z.infer<typeof diskAdditionSchema>;

export const startAdditionBodySchema = z.strictObject({ busId: z.string().min(1), label: z.string() });

export type StartAdditionBody = z.infer<typeof startAdditionBodySchema>;

/** `POST /api/disk-additions`: 202; 400 `label-missing`; 409 `label-in-use`, `already-added` or `not-listed`. */
export const startAdditionRoute = {
  method: "POST",
  path: "/api/disk-additions",
  body: startAdditionBodySchema,
  response: z.strictObject({ additionId: z.string() }),
} as const;

/** `GET /api/disk-additions/:additionId`; 404 `not-found`. */
export const getAdditionRoute = {
  method: "GET",
  path: "/api/disk-additions/:additionId",
  response: diskAdditionSchema,
} as const;

export const additionIdParamsSchema = z.strictObject({ additionId: z.string().min(1) });

/** `POST /api/disk-additions/:additionId/confirm`: 202, adds the Disk with every Pool found; 404 `not-found`; 409 `not-applicable` unless `found`. */
export const confirmAdditionRoute = { method: "POST", path: "/api/disk-additions/:additionId/confirm" } as const;

/** `POST /api/disks/:diskId/wake`: 202. Wakes each of the Disk's Pools that can be woken (devices 0007). */
export const wakeDiskRoute = { method: "POST", path: "/api/disks/:diskId/wake" } as const;

export const sleepDiskBodySchema = z.strictObject({ endBrowsing: z.boolean().optional(), stopScrub: z.boolean().optional() });

export type SleepDiskBody = z.infer<typeof sleepDiskBodySchema>;

/**
 * `POST /api/disks/:diskId/sleep`: 202; 409 `run-active`, `browse-open` (unless `endBrowsing`), `scrub-running`
 * (unless `stopScrub`) or `resilvering`. Exports each of its Pools first.
 */
export const sleepDiskRoute = { method: "POST", path: "/api/disks/:diskId/sleep", body: sleepDiskBodySchema } as const;

/**
 * `POST /api/pools/:poolId/wake`: 202. Wakes the Pool's Disks and imports only this Pool (devices 0007); 409
 * `read-only` while it is open read-only (devices 0012).
 */
export const wakePoolRoute = { method: "POST", path: "/api/pools/:poolId/wake" } as const;

/**
 * `POST /api/pools/:poolId/sleep`: 202; 409 `run-active`, `browse-open`, `scrub-running` or `resilvering`, as for a
 * Disk. Exports the Pool, then sleeps each of its Disks that no other leased Pool holds (devices 0007).
 */
export const sleepPoolRoute = { method: "POST", path: "/api/pools/:poolId/sleep", body: sleepDiskBodySchema } as const;

/** `GET /api/pools/:poolId`; 404 `not-found`. */
export const getPoolRoute = { method: "GET", path: "/api/pools/:poolId", response: poolDetailSchema } as const;

export const poolStatusResponseSchema = z.strictObject({
  /** Null while the Pool isn't imported: its status is never read then, so reading it never wakes a Disk. */
  status: poolStatusViewSchema.nullable(),
});

/** `GET /api/pools/:poolId/status`; 404 `not-found`. */
export const getPoolStatusRoute = {
  method: "GET",
  path: "/api/pools/:poolId/status",
  response: poolStatusResponseSchema,
} as const;

export const scrubPoolBodySchema = z.strictObject({ action: z.enum(["start", "stop"]) });

export type ScrubPoolBody = z.infer<typeof scrubPoolBodySchema>;

/**
 * `POST /api/pools/:poolId/scrub`: 204; 409 `asleep` when the Pool isn't imported, `resilvering` during a resilver,
 * `read-only` while it is open read-only (devices 0012).
 */
export const scrubPoolRoute = { method: "POST", path: "/api/pools/:poolId/scrub", body: scrubPoolBodySchema } as const;

export const exportPoolBodySchema = z.strictObject({ endBrowsing: z.boolean().optional(), stopScrub: z.boolean().optional() });

export type ExportPoolBody = z.infer<typeof exportPoolBodySchema>;

/**
 * `POST /api/pools/:poolId/export`: 202; 409 `run-active`, `browse-open` (unless `endBrowsing`), `scrub-running`
 * (unless `stopScrub`), `resilvering`, or `not-applicable` when the Pool isn't imported. Exports only this Pool and
 * leaves its Disks bound; each then sleeps only as its own setting says. Import is Wake pool.
 */
export const exportPoolRoute = { method: "POST", path: "/api/pools/:poolId/export", body: exportPoolBodySchema } as const;

export const importAnywayBodySchema = z.strictObject({ confirmed: z.literal(true) });

/** `POST /api/pools/:poolId/import-anyway`: 202; 409 `not-applicable`, or `read-only` while it is open read-only. */
export const importAnywayRoute = {
  method: "POST",
  path: "/api/pools/:poolId/import-anyway",
  body: importAnywayBodySchema,
} as const;

export const openReadOnlyBodySchema = z.strictObject({ confirmed: z.literal(true) });

export type OpenReadOnlyBody = z.infer<typeof openReadOnlyBodySchema>;

/**
 * `POST /api/pools/:poolId/open-read-only`: 202, imports the stale side of a Mirror read-only, never forced, and
 * holds it open by hand (devices 0012); 404 `not-found`; 409 `not-applicable` unless the Pool has `stale-mirror-disk`,
 * isn't imported, its present side is the one missing since and the other side's Disk isn't found, or `run-active`.
 * The open runs in the background, as Import anyway does: a failure after the helper call, such as
 * `pool-in-use-elsewhere`, shows as the Pool's problem.
 */
export const openReadOnlyRoute = {
  method: "POST",
  path: "/api/pools/:poolId/open-read-only",
  body: openReadOnlyBodySchema,
} as const;

/**
 * Why Destroy pool was refused or failed (devices 0011). The blocks first, then the target and confirmation reasons of
 * platform 0016; `busy`: the helper found the pool in use; `destroy-failed`: the host's command failed, with its
 * message.
 */
export const poolDestroyErrorCodes = [
  ...poolDestroyBlockSchema.options,
  "not-found",
  "busy",
  "target-in-use",
  "target-system",
  "confirmation-required",
  "confirmation-mismatch",
  "confirmation-expired",
  "confirmation-stale",
  "destroy-failed",
  "helper-unavailable",
] as const;
export const poolDestroyErrorCodeSchema = z.enum(poolDestroyErrorCodes);
export type PoolDestroyErrorCode = z.infer<typeof poolDestroyErrorCodeSchema>;

export const destroyPoolBodySchema = z.strictObject({ confirmation: confirmationArgument });

export type DestroyPoolBody = z.infer<typeof destroyPoolBodySchema>;

export const destroyPoolResponseSchema = z.strictObject({ disksForgotten: z.array(destroyedPoolDiskSchema) });

export type DestroyPoolResponse = z.infer<typeof destroyPoolResponseSchema>;

/**
 * `POST /api/pools/:poolId/destroy`: 200 with the Disks forgotten; 404 `not-found`; 409 `asleep`, `read-only`,
 * `has-jobs` or `run-active` before any host command, else a target or confirmation reason or `busy`; 502 `destroy-failed`; 503
 * `helper-unavailable` (devices 0011).
 */
export const destroyPoolRoute = {
  method: "POST",
  path: "/api/pools/:poolId/destroy",
  body: destroyPoolBodySchema,
  response: destroyPoolResponseSchema,
} as const;

/**
 * Why Remove disk was refused or failed (devices 0013): the blocks first; `export-failed`: exporting one of its Pools
 * failed, with the host's message, and nothing changed.
 */
export const diskRemoveErrorCodes = [...diskRemoveBlockSchema.options, "not-found", "export-failed", "helper-unavailable"] as const;
export const diskRemoveErrorCodeSchema = z.enum(diskRemoveErrorCodes);
export type DiskRemoveErrorCode = z.infer<typeof diskRemoveErrorCodeSchema>;

export const removeDiskResponseSchema = z.strictObject({
  poolsRemoved: z.array(removedDiskPoolSchema),
  poolsKept: z.array(removedDiskPoolSchema),
});

export type RemoveDiskResponse = z.infer<typeof removeDiskResponseSchema>;

/**
 * `POST /api/disks/:diskId/remove`: 200 with the Pools removed and the Mirrors kept; 404 `not-found`; 409 with a block
 * before any host command; 502 `export-failed`; 503 `helper-unavailable` (devices 0013).
 */
export const removeDiskRoute = {
  method: "POST",
  path: "/api/disks/:diskId/remove",
  response: removeDiskResponseSchema,
} as const;

export const confirmPortBodySchema = z.strictObject({ busId: z.string().min(1) });

/** `POST /api/disks/:diskId/confirm-port`: 202; 409 `not-applicable` when the bus id is not a candidate. */
export const confirmPortRoute = {
  method: "POST",
  path: "/api/disks/:diskId/confirm-port",
  body: confirmPortBodySchema,
} as const;

export const DISK_EVENTS_HEARTBEAT_MS = 25_000;
