import { asc, eq, sql } from "drizzle-orm";
import type { Db, Executor } from "./database.ts";
import { diskHealth, disks } from "./schema.ts";

export type DiskRow = typeof disks.$inferSelect;

/** A Disk as Add disk saves it. `sleepWhenIdle` and `spinDownOnSleep` start on and the problem columns start empty. */
export interface NewDisk {
  readonly id: string;
  readonly label: string;
  readonly usbVendor: string;
  readonly usbProduct: string;
  readonly usbSerial: string;
  readonly usbPort: string;
  readonly usbModel: string | null;
  readonly sizeBytes: number | null;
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

/** A Disk alone; `addDisk` in pools.ts saves a Disk with its Pools. */
export function insertDisk(db: Executor, disk: NewDisk, now: string): DiskRow {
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

/** A successful wake of the Disk: when, and the port it had. */
export function recordWake(db: Db, id: string, wake: { readonly at: string; readonly usbPort: string }): void {
  db.update(disks).set({ lastWokenAt: wake.at, usbPort: wake.usbPort, updatedAt: wake.at }).where(eq(disks.id, id)).run();
}

/** The Disk's own problem (devices 0006): power and identity; a Pool's problem is on the Pool. */
export function setDiskProblem(db: Db, id: string, problem: StoredProblem): void {
  db.update(disks).set({ problemCode: problem.code, problemMessage: problem.message, problemAt: problem.at }).where(eq(disks.id, id)).run();
}

export function clearDiskProblem(db: Db, id: string): void {
  db.update(disks).set({ problemCode: null, problemMessage: null, problemAt: null }).where(eq(disks.id, id)).run();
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
