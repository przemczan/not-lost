import { sql } from "drizzle-orm";
import { check, index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

/** Facts about the database itself, as key and value. The feature tables are added by the Tasks that need them. */
export const schemaInfo = sqliteTable("schema_info", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

/** The one admin account: a single row with `id = 1`. No password hash means no password is set yet. */
export const admin = sqliteTable(
  "admin",
  {
    id: integer("id").primaryKey(),
    passwordHash: text("password_hash"),
    passwordChangedAt: text("password_changed_at"),
    failedSignIns: integer("failed_sign_ins").notNull().default(0),
    pausedUntil: text("paused_until"),
  },
  (table) => [check("admin_single_row", sql`${table.id} = 1`)],
);

/** Server-side sessions. Only the SHA-256 of the cookie's token is stored. Times are ISO UTC. */
export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: text("created_at").notNull(),
  lastSeenAt: text("last_seen_at").notNull(),
});

/** The append-only audit log. Database triggers refuse UPDATE and DELETE (see the migration). */
export const auditEntries = sqliteTable(
  "audit_entries",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    who: text("who").notNull(),
    action: text("action").notNull(),
    // No foreign keys: an entry outlives its disk and its pool.
    diskId: text("disk_id"),
    diskName: text("disk_name"),
    /** Filled for an entry about a Pool (devices 0006); older entries name only their disk. */
    poolId: text("pool_id"),
    poolName: text("pool_name"),
    result: text("result").notNull(),
    detail: text("detail").notNull(),
  },
  (table) => [
    index("audit_entries_at_index").on(table.at),
    index("audit_entries_disk_at_index").on(table.diskId, table.at),
    index("audit_entries_pool_at_index").on(table.poolId, table.at),
  ],
);

/**
 * A Disk: the physical USB disk (devices 0006). The USB columns are the device's fingerprint parts (devices 0001);
 * `usb_port` is the sysfs bus id it was last seen on, such as `2-1.3`. The problem columns hold the Disk's own last
 * problem (power and identity); the live power state is never stored (devices 0002). Its Pools link through
 * `pool_members`.
 */
export const disks = sqliteTable(
  "disks",
  {
    id: text("id").primaryKey(),
    label: text("label").notNull(),
    usbVendor: text("usb_vendor").notNull(),
    usbProduct: text("usb_product").notNull(),
    usbSerial: text("usb_serial").notNull(),
    usbPort: text("usb_port").notNull(),
    usbModel: text("usb_model"),
    sizeBytes: integer("size_bytes"),
    sleepWhenIdle: integer("sleep_when_idle", { mode: "boolean" }).notNull().default(true),
    spinDownOnSleep: integer("spin_down_on_sleep", { mode: "boolean" }).notNull().default(true),
    lastWokenAt: text("last_woken_at"),
    problemCode: text("problem_code"),
    problemMessage: text("problem_message"),
    problemAt: text("problem_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("disks_fingerprint_index")
      .on(table.usbVendor, table.usbProduct, table.usbSerial)
      .where(sql`${table.usbSerial} <> ''`),
    uniqueIndex("disks_label_index").on(sql`lower(${table.label})`),
  ],
);

/** A Pool's layout (devices 0006), kept equal to the contracts' `PoolLayout`. */
export const poolLayouts = ["single", "mirror"] as const;
export type PoolLayoutValue = (typeof poolLayouts)[number];

/**
 * A ZFS pool on one or two Disks (devices 0006), recognised by its GUID, never its name. The problem and space columns
 * are the last known facts; the live import state is never stored. The retention columns are the Pool's policy,
 * shaped as the contracts' `RetentionPolicy` and checked by the server (snapshots 0002, 0006).
 */
export const pools = sqliteTable("pools", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  guid: text("guid").notNull().unique(),
  layout: text("layout", { enum: poolLayouts }).notNull(),
  sizeBytes: integer("size_bytes"),
  allocatedBytes: integer("allocated_bytes"),
  spaceAt: text("space_at"),
  retentionDays: integer("retention_days").notNull().default(7),
  retentionWeeks: integer("retention_weeks").notNull().default(4),
  retentionMonths: integer("retention_months").notNull().default(6),
  retentionYears: integer("retention_years").notNull().default(0),
  problemCode: text("problem_code"),
  problemMessage: text("problem_message"),
  problemAt: text("problem_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * One of a Pool's disks (devices 0006): the Partition or Whole disk it uses. `disk_id` is null while the member's Disk
 * isn't added. `vdev_guid`, `partition_uuid` and `whole_disk` are null until the first wake reads them from the host
 * (a migrated Pool); `partition_uuid` stays null for a Whole disk. `missing_since` is set while a Mirror imports without
 * this member (devices 0007).
 */
export const poolMembers = sqliteTable(
  "pool_members",
  {
    poolId: text("pool_id")
      .notNull()
      .references(() => pools.id, { onDelete: "cascade" }),
    diskId: text("disk_id").references(() => disks.id, { onDelete: "cascade" }),
    vdevGuid: text("vdev_guid"),
    partitionUuid: text("partition_uuid"),
    partitionNumber: integer("partition_number"),
    wholeDisk: integer("whole_disk", { mode: "boolean" }),
    missingSince: text("missing_since"),
  },
  (table) => [
    uniqueIndex("pool_members_vdev_index").on(table.poolId, table.vdevGuid),
    uniqueIndex("pool_members_disk_index").on(table.poolId, table.diskId),
    index("pool_members_disk_id_index").on(table.diskId),
  ],
);

/**
 * A dataset's own retention policy (snapshots 0005), by its path below the pool (`backups`, `backups/photos`; never
 * the root dataset, whose policy is the Pool's). A row for a dataset that no longer exists is ignored, and applies
 * again if a dataset of that name comes back.
 */
export const datasetRetention = sqliteTable(
  "dataset_retention",
  {
    poolId: text("pool_id")
      .notNull()
      .references(() => pools.id, { onDelete: "cascade" }),
    datasetPath: text("dataset_path").notNull(),
    days: integer("days").notNull(),
    weeks: integer("weeks").notNull(),
    months: integer("months").notNull(),
    years: integer("years").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.poolId, table.datasetPath] })],
);

/**
 * A disk's last SMART read (devices 0005), one row per disk, kept while the disk sleeps. `report` is the contracts'
 * `SmartReport` as JSON, null when the read gave no SMART data; `unavailable_reason` then says why. The status and its
 * reasons are not stored: the server derives them from the report on every read, so the rule lives in one place and a
 * changed threshold applies to reports already saved.
 */
export const diskHealth = sqliteTable("disk_health", {
  diskId: text("disk_id")
    .primaryKey()
    .references(() => disks.id, { onDelete: "cascade" }),
  report: text("report", { mode: "json" }).$type<unknown>(),
  unavailableReason: text("unavailable_reason"),
  readAt: text("read_at").notNull(),
});

/** How far an Add a pool got (platform 0017), kept equal to the contracts' `PoolAdditionStep`. */
export const poolAdditionSteps = [
  "exporting",
  "exported",
  "partition-written",
  "label-cleared",
  "pool-created",
  "reimporting",
  "done",
  "failed",
] as const;
export type PoolAdditionStepValue = (typeof poolAdditionSteps)[number];

/** The space an Add took, shaped as the contracts' `PoolAdditionSpace`: core doesn't depend on @notlost/contracts. */
export type StoredPoolAdditionSpace =
  | { readonly kind: "free-space"; readonly startBytes: number; readonly sizeBytes: number | "rest" }
  | { readonly kind: "empty-partition" | "destroyed-pool"; readonly number: number };

/** A Pool an Add exported, shaped as the contracts' `PoolAdditionExportedPool`. */
export interface StoredExportedPool {
  readonly guid: string;
  readonly poolId: string | null;
  readonly name: string;
  readonly reimported: boolean | null;
  readonly message: string | null;
}

/**
 * An Add a pool on an added Disk (platform 0017), stored before each next step so a restart imports the Pools it
 * exported again. `exported_pools` is recorded before the first export; `pool_id` is the new Pool once stored.
 */
export const poolAdditions = sqliteTable(
  "pool_additions",
  {
    id: text("id").primaryKey(),
    diskId: text("disk_id")
      .notNull()
      .references(() => disks.id, { onDelete: "cascade" }),
    step: text("step", { enum: poolAdditionSteps }).notNull(),
    space: text("space", { mode: "json" }).$type<StoredPoolAdditionSpace>().notNull(),
    poolName: text("pool_name").notNull(),
    exportedPools: text("exported_pools", { mode: "json" })
      .$type<StoredExportedPool[]>()
      .notNull()
      .default(sql`'[]'`),
    poolId: text("pool_id").references(() => pools.id, { onDelete: "set null" }),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    startedAt: text("started_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [index("pool_additions_disk_index").on(table.diskId, table.step)],
);

/**
 * An SMB share. `address` is the UNC path `//server/share`. The password is stored as a secret blob bound to
 * `id`, `address` and `username` (see docs/platform/helper-spec.md), so changing either needs the password again.
 */
export const smbShares = sqliteTable("smb_shares", {
  id: text("id").primaryKey(),
  address: text("address").notNull(),
  username: text("username").notNull(),
  encryptedPassword: text("encrypted_password").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// The sync value sets, kept equal to the contracts' enums: core doesn't depend on @notlost/contracts.
export const syncRunTriggers = ["manual", "schedule"] as const;
export const syncRunStatuses = ["queued", "running", "succeeded", "failed", "cancelled", "skipped"] as const;
export const syncRunSteps = ["queued", "waking", "mounting", "copying", "snapshot", "pruning", "finishing"] as const;
export const syncRunStepOutcomes = ["done", "failed", "cancelled", "warning"] as const;
export const syncRunLogKinds = ["info", "copied", "deleted", "warning", "error"] as const;

export type SyncRunStatusValue = (typeof syncRunStatuses)[number];
export type SyncRunStepValue = (typeof syncRunSteps)[number];
export type SyncRunLogKindValue = (typeof syncRunLogKinds)[number];

/** One entry of `sync_runs.steps`, shaped as the contracts' `RunStepRecord`. */
export interface StoredRunStep {
  readonly step: SyncRunStepValue;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly outcome: (typeof syncRunStepOutcomes)[number] | null;
}

/** `sync_runs.settings`, shaped as the contracts' `RunSettings`. */
export interface StoredRunSettings {
  readonly address: string;
  readonly sourceSubpath: string;
  readonly destinationPath: string;
  readonly mirror: boolean;
  /** Absent on runs stored before the setting existed, which counts as on. */
  readonly automaticSnapshots?: boolean;
  readonly excludes: string[];
}

/**
 * `sync_jobs.schedule`, shaped as the contracts' `Schedule` (sync 0002). The server validates it on write and on
 * read; core doesn't depend on @notlost/contracts.
 */
export type StoredSchedule =
  | { readonly kind: "daily"; readonly time: string }
  | { readonly kind: "weekly"; readonly weekdays: readonly number[]; readonly time: string }
  | { readonly kind: "monthly"; readonly day: number; readonly time: string };

/**
 * A sync job. Each job owns its own `smb_shares` row; `source_subpath` `''` is the share root. `schedule_set_at` is
 * the catch-up baseline: set when the schedule changes or the job is enabled, and no time at or before it is caught
 * up (sync 0002).
 */
export const syncJobs = sqliteTable(
  "sync_jobs",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    shareId: text("share_id")
      .notNull()
      .unique()
      .references(() => smbShares.id),
    sourceSubpath: text("source_subpath").notNull(),
    poolId: text("pool_id")
      .notNull()
      .references(() => pools.id),
    /** A folder from the Pool's root dataset (sync 0008). */
    destinationPath: text("destination_path").notNull(),
    mirror: integer("mirror", { mode: "boolean" }).notNull().default(true),
    /** Whether a successful run takes a snapshot and prunes (snapshots 0007). */
    automaticSnapshots: integer("automatic_snapshots", { mode: "boolean" }).notNull().default(true),
    excludes: text("excludes", { mode: "json" }).$type<string[]>().notNull(),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    schedule: text("schedule", { mode: "json" }).$type<StoredSchedule>(),
    scheduleSetAt: text("schedule_set_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [uniqueIndex("sync_jobs_name_index").on(sql`lower(${table.name})`), index("sync_jobs_pool_index").on(table.poolId)],
);

/**
 * One run of a job, queued on its Pool (sync 0008). `job_name`, `pool_name` and `disk_label` (the labels of the Pool's
 * Disks, joined) are copied when it is queued, so the row outlives its job and its Pool; `settings`
 * is copied when it leaves the queue. A skipped run keeps its skip reason in `error_code`. `log_seq` is the seq of the
 * newest stored log line; `log_trimmed` counts the lines the cap dropped (sync 0006).
 */
export const syncRuns = sqliteTable(
  "sync_runs",
  {
    id: text("id").primaryKey(),
    jobId: text("job_id").references(() => syncJobs.id, { onDelete: "set null" }),
    jobName: text("job_name").notNull(),
    /** Null once the Pool is destroyed; the run stays in history by its names (devices 0011). */
    poolId: text("pool_id").references(() => pools.id, { onDelete: "set null" }),
    poolName: text("pool_name").notNull(),
    diskLabel: text("disk_label").notNull(),
    trigger: text("trigger", { enum: syncRunTriggers }).notNull(),
    dryRun: integer("dry_run", { mode: "boolean" }).notNull().default(false),
    keepAwake: integer("keep_awake", { mode: "boolean" }).notNull().default(false),
    scheduledFor: text("scheduled_for"),
    status: text("status", { enum: syncRunStatuses }).notNull(),
    step: text("step", { enum: syncRunSteps }),
    steps: text("steps", { mode: "json" })
      .$type<StoredRunStep[]>()
      .notNull()
      .default(sql`'[]'`),
    queuedAt: text("queued_at").notNull(),
    startedAt: text("started_at"),
    endedAt: text("ended_at"),
    settings: text("settings", { mode: "json" }).$type<StoredRunSettings>(),
    helperHandle: text("helper_handle"),
    helperSeq: integer("helper_seq").notNull().default(0),
    mountId: text("mount_id"),
    copySeqBase: integer("copy_seq_base"),
    filesCopied: integer("files_copied"),
    bytesCopied: integer("bytes_copied"),
    filesDeleted: integer("files_deleted"),
    exitCode: integer("exit_code"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    warningCode: text("warning_code"),
    warningMessage: text("warning_message"),
    snapshotName: text("snapshot_name"),
    /** The full name of the dataset the run's snapshot was taken on, recursive below it (snapshots 0005). */
    snapshotDataset: text("snapshot_dataset"),
    progressBytes: integer("progress_bytes"),
    progressPercent: real("progress_percent"),
    progressRate: integer("progress_rate"),
    progressFiles: integer("progress_files"),
    progressDeleted: integer("progress_deleted"),
    currentFile: text("current_file"),
    logSeq: integer("log_seq").notNull().default(0),
    logTrimmed: integer("log_trimmed").notNull().default(0),
    logRemovedAt: text("log_removed_at"),
    seenAt: text("seen_at"),
  },
  (table) => [
    index("sync_runs_pool_status_index").on(table.poolId, table.status, table.queuedAt),
    index("sync_runs_job_index").on(table.jobId, table.queuedAt),
    index("sync_runs_queued_at_index").on(table.queuedAt),
    index("sync_runs_seen_at_index").on(table.seenAt),
    // A scheduled time is handled once: run or skipped (sync 0002).
    uniqueIndex("sync_runs_job_scheduled_for_index")
      .on(table.jobId, table.scheduledFor)
      .where(sql`${table.scheduledFor} IS NOT NULL`),
  ],
);

/** A run's stored log lines, by the seq the run gave them. Deleted with the run, and by retention (sync 0006). */
export const syncRunLog = sqliteTable(
  "sync_run_log",
  {
    runId: text("run_id")
      .notNull()
      .references(() => syncRuns.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    at: text("at").notNull(),
    kind: text("kind", { enum: syncRunLogKinds }).notNull(),
    text: text("text").notNull(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.seq] }), index("sync_run_log_kind_index").on(table.runId, table.kind)],
);
