import { asc, eq, sql } from "drizzle-orm";
import type { Db } from "./database.ts";
import { disks } from "./schema.ts";

export type DiskRow = typeof disks.$inferSelect;

/** What Add disk saves. `sleepWhenIdle` starts on and the problem and space columns start empty. */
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

/** A disk's retention policy, shaped as the contracts' `RetentionPolicy`: core doesn't depend on @notlost/contracts. */
export interface StoredRetention {
  readonly days: number;
  readonly weeks: number;
  readonly months: number;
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

/** Null when there is no such disk. A new disk keeps 7 days, 4 weeks and 6 months. */
export function getRetention(db: Db, id: string): StoredRetention | null {
  const row = db
    .select({ days: disks.retentionDays, weeks: disks.retentionWeeks, months: disks.retentionMonths })
    .from(disks)
    .where(eq(disks.id, id))
    .get();
  return row ?? null;
}

/** The server validates the policy first (counts 0–999, at least one 1 or more). */
export function saveRetention(db: Db, id: string, policy: StoredRetention): void {
  db.update(disks)
    .set({ retentionDays: policy.days, retentionWeeks: policy.weeks, retentionMonths: policy.months })
    .where(eq(disks.id, id))
    .run();
}
