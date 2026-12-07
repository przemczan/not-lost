import { and, asc, eq, sql } from "drizzle-orm";
import type { Db } from "./database.ts";
import { datasetRetention, diskHealth, disks } from "./schema.ts";

export type DiskRow = typeof disks.$inferSelect;

/** What Add disk saves. `sleepWhenIdle` and `spinDownOnSleep` start on and the problem and space columns start empty. */
export interface NewDisk {
  readonly id: string;
  readonly label: string;
  readonly usbVendor: string;
  readonly usbProduct: string;
  readonly usbSerial: string;
  readonly usbPort: string;
  readonly usbModel: string | null;
  readonly sizeBytes: number | null;
  readonly poolName: string;
  readonly poolGuid: string;
}

export interface DiskSettingsChange {
  readonly label?: string;
  readonly sleepWhenIdle?: boolean;
  readonly spinDownOnSleep?: boolean;
}

export interface StoredProblem {
  readonly code: string;
  readonly message: string;
  /** ISO UTC. */
  readonly at: string;
}

export interface StoredSpace {
  readonly sizeBytes: number;
  readonly allocatedBytes: number;
  /** ISO UTC. */
  readonly at: string;
}

/**
 * A disk's last SMART read. `report` is the contracts' `SmartReport` as saved (the server validates it on read; core
 * doesn't depend on @notlost/contracts); null when the read gave no SMART data, with `unavailableReason` saying why.
 */
export interface StoredHealth {
  readonly report: unknown;
  readonly unavailableReason: string | null;
  /** ISO UTC. */
  readonly readAt: string;
}

/** A retention policy, shaped as the contracts' `RetentionPolicy`: core doesn't depend on @notlost/contracts. */
export interface StoredRetention {
  readonly days: number;
  readonly weeks: number;
  readonly months: number;
  readonly years: number;
}

/** A dataset's own policy, by its path below the pool (snapshots 0005). */
export interface StoredDatasetRetention {
  readonly datasetPath: string;
  readonly policy: StoredRetention;
}

/** Every disk, by label without regard to case. */
export function listDisks(db: Db): DiskRow[] {
  return db
    .select()
    .from(disks)
    .orderBy(asc(sql`lower(${disks.label})`), asc(disks.id))
    .all();
}

export function getDisk(db: Db, id: string): DiskRow | undefined {
  return db.select().from(disks).where(eq(disks.id, id)).get();
}

export function insertDisk(db: Db, disk: NewDisk, now: string): DiskRow {
  return db
    .insert(disks)
    .values({ ...disk, createdAt: now, updatedAt: now })
    .returning()
    .get();
}

/** Returns the row after the change, or undefined when there is no such disk. */
export function updateDiskSettings(db: Db, id: string, changes: DiskSettingsChange, now: string): DiskRow | undefined {
  return db
    .update(disks)
    .set({
      ...(changes.label === undefined ? {} : { label: changes.label }),
      ...(changes.sleepWhenIdle === undefined ? {} : { sleepWhenIdle: changes.sleepWhenIdle }),
      ...(changes.spinDownOnSleep === undefined ? {} : { spinDownOnSleep: changes.spinDownOnSleep }),
      updatedAt: now,
    })
    .where(eq(disks.id, id))
    .returning()
    .get();
}

/** The sysfs bus id the disk was last seen on. */
export function setDiskPort(db: Db, id: string, usbPort: string, now: string): void {
  db.update(disks).set({ usbPort, updatedAt: now }).where(eq(disks.id, id)).run();
}

/** A successful wake: when, and the port and pool name the disk had. */
export function recordWake(db: Db, id: string, wake: { readonly at: string; readonly usbPort: string; readonly poolName: string }): void {
  db.update(disks)
    .set({ lastWokenAt: wake.at, usbPort: wake.usbPort, poolName: wake.poolName, updatedAt: wake.at })
    .where(eq(disks.id, id))
    .run();
}

export function setProblem(db: Db, id: string, problem: StoredProblem): void {
  db.update(disks).set({ problemCode: problem.code, problemMessage: problem.message, problemAt: problem.at }).where(eq(disks.id, id)).run();
}

export function clearProblem(db: Db, id: string): void {
  db.update(disks).set({ problemCode: null, problemMessage: null, problemAt: null }).where(eq(disks.id, id)).run();
}

export function recordSpace(db: Db, id: string, space: StoredSpace): void {
  db.update(disks)
    .set({ poolSizeBytes: space.sizeBytes, poolAllocatedBytes: space.allocatedBytes, spaceAt: space.at })
    .where(eq(disks.id, id))
    .run();
}

/** The disk's policy; null when there is no such disk. A new disk keeps 7 days, 4 weeks, 6 months and 0 years. */
export function getRetention(db: Db, id: string): StoredRetention | null {
  const row = db
    .select({ days: disks.retentionDays, weeks: disks.retentionWeeks, months: disks.retentionMonths, years: disks.retentionYears })
    .from(disks)
    .where(eq(disks.id, id))
    .get();
  return row ?? null;
}

/** The server validates the policy first (counts 0–999, at least one 1 or more). */
export function saveRetention(db: Db, id: string, policy: StoredRetention): void {
  db.update(disks)
    .set({ retentionDays: policy.days, retentionWeeks: policy.weeks, retentionMonths: policy.months, retentionYears: policy.years })
    .where(eq(disks.id, id))
    .run();
}

/** The datasets' own policies of a disk, by path. */
export function listDatasetRetention(db: Db, diskId: string): StoredDatasetRetention[] {
  return db
    .select()
    .from(datasetRetention)
    .where(eq(datasetRetention.diskId, diskId))
    .orderBy(asc(datasetRetention.datasetPath))
    .all()
    .map((row) => ({
      datasetPath: row.datasetPath,
      policy: { days: row.days, weeks: row.weeks, months: row.months, years: row.years },
    }));
}

/** Sets a dataset's own policy, or with null removes it so the dataset uses its parent's. The server validates first. */
export function saveDatasetRetention(db: Db, diskId: string, datasetPath: string, policy: StoredRetention | null, now: string): void {
  if (policy === null) {
    db.delete(datasetRetention)
      .where(and(eq(datasetRetention.diskId, diskId), eq(datasetRetention.datasetPath, datasetPath)))
      .run();
    return;
  }
  db.insert(datasetRetention)
    .values({ diskId, datasetPath, ...policy, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [datasetRetention.diskId, datasetRetention.datasetPath],
      set: { ...policy, updatedAt: now },
    })
    .run();
}

/** Saves a disk's last SMART read, replacing the one before. */
export function recordHealth(db: Db, diskId: string, health: StoredHealth): void {
  const values = { report: health.report ?? null, unavailableReason: health.unavailableReason, readAt: health.readAt };
  db.insert(diskHealth)
    .values({ diskId, ...values })
    .onConflictDoUpdate({ target: diskHealth.diskId, set: values })
    .run();
}

/** A disk's last SMART read; null until it is first read. */
export function getHealth(db: Db, diskId: string): StoredHealth | null {
  const row = db.select().from(diskHealth).where(eq(diskHealth.diskId, diskId)).get();
  return row === undefined ? null : toStoredHealth(row);
}

function toStoredHealth(row: typeof diskHealth.$inferSelect): StoredHealth {
  return { report: row.report ?? null, unavailableReason: row.unavailableReason, readAt: row.readAt };
}
