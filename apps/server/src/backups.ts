import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Sqlite } from "@notlost/core";

export const SCHEDULED_PREFIX = "notlost-";
export const PRE_MIGRATION_PREFIX = "pre-migration-";
export const KEPT_SCHEDULED_BACKUPS = 7;

const SUFFIX = ".sqlite";

/** `backups/`, next to the database file. */
export function backupsFolder(databasePath: string): string {
  return join(dirname(databasePath), "backups");
}

/** `20261207T101500Z`: file-name safe, and sorts the same as the time does. */
export function backupTimestamp(now: Date): string {
  return now
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replaceAll(/[-:]/g, "");
}

/** Writes a consistent copy of the open database with `VACUUM INTO`, creating the folder (mode 0700) when missing. */
export function backUpTo(sqlite: Sqlite, folder: string, name: string): string {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, name);
  sqlite.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
  return path;
}

export function backUpBeforeMigration(sqlite: Sqlite, databasePath: string, now: Date): string {
  return backUpTo(sqlite, backupsFolder(databasePath), `${PRE_MIGRATION_PREFIX}${backupTimestamp(now)}${SUFFIX}`);
}

export function backUpScheduled(sqlite: Sqlite, databasePath: string, now: Date): string {
  const folder = backupsFolder(databasePath);
  const path = backUpTo(sqlite, folder, `${SCHEDULED_PREFIX}${backupTimestamp(now)}${SUFFIX}`);
  removeAllButNewest(folder, SCHEDULED_PREFIX, KEPT_SCHEDULED_BACKUPS);
  return path;
}

/** Drops the pre-migration backups older than the one just taken, which is the newest by name. */
export function removeOlderPreMigrationBackups(databasePath: string): void {
  removeAllButNewest(backupsFolder(databasePath), PRE_MIGRATION_PREFIX, 1);
}

/** Only files with the given prefix and `.sqlite` suffix are touched; the timestamp makes name order time order. */
function removeAllButNewest(folder: string, prefix: string, keep: number): void {
  const names = readdirSync(folder)
    .filter((name) => name.startsWith(prefix) && name.endsWith(SUFFIX))
    .toSorted();
  for (const name of names.slice(0, Math.max(0, names.length - keep))) rmSync(join(folder, name), { force: true });
}
