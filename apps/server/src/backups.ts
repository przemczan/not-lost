import {
  chmodSync,
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Sqlite } from "@notlost/core";

export const SCHEDULED_PREFIX = "notlost-";
export const PRE_MIGRATION_PREFIX = "pre-migration-";
export const KEPT_SCHEDULED_BACKUPS = 7;

const SUFFIX = ".sqlite";
const CONFIG_SUFFIX = ".config.env";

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

/** Makes the file's contents, or the folder's entries, durable before the next step relies on them. */
export function fsyncPath(path: string): void {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Writes a consistent copy of the open database with `VACUUM INTO`, creating the folder (mode 0700) when missing.
 * `VACUUM INTO` never syncs its output, and a rollback or an undo may rely on the copy as soon as this returns, so it is
 * written as `<name>.partial`, synced and renamed: a copy under its own name is always whole.
 */
export function backUpTo(sqlite: Sqlite, folder: string, name: string): string {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, name);
  const partial = `${path}.partial`;
  rmSync(partial, { force: true });
  try {
    sqlite.exec(`VACUUM INTO '${partial.replaceAll("'", "''")}'`);
    fsyncPath(partial);
    renameSync(partial, path);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  fsyncPath(folder);
  return path;
}

export function backUpBeforeMigration(sqlite: Sqlite, databasePath: string, now: Date): string {
  return backUpTo(sqlite, backupsFolder(databasePath), `${PRE_MIGRATION_PREFIX}${backupTimestamp(now)}${SUFFIX}`);
}

export function backUpScheduled(sqlite: Sqlite, databasePath: string, now: Date): string {
  const path = backUpTo(sqlite, backupsFolder(databasePath), `${SCHEDULED_PREFIX}${backupTimestamp(now)}${SUFFIX}`);
  removeAllButNewest(path, SCHEDULED_PREFIX, SUFFIX, KEPT_SCHEDULED_BACKUPS);
  return path;
}

/**
 * The scheduled backup plus a copy of the settings file under the same timestamp, `notlost-<ts>.config.env`, readable
 * by its owner only, as the database copies are. Both kinds keep their newest 7.
 */
export function backUpWithConfig(sqlite: Sqlite, databasePath: string, configFilePath: string, now: Date): string[] {
  const databaseCopy = backUpScheduled(sqlite, databasePath, now);
  const folder = backupsFolder(databasePath);
  const configCopy = join(folder, `${SCHEDULED_PREFIX}${backupTimestamp(now)}${CONFIG_SUFFIX}`);
  writeFileSync(configCopy, readFileSync(configFilePath), { mode: 0o600 });
  // The mode above applies only to a new file; a second backup within the same second reuses the name.
  chmodSync(configCopy, 0o600);
  removeAllButNewest(configCopy, SCHEDULED_PREFIX, CONFIG_SUFFIX, KEPT_SCHEDULED_BACKUPS);
  return [databaseCopy, configCopy];
}

/** Drops every pre-migration backup but `kept`, the one just taken. */
export function removeOlderPreMigrationBackups(kept: string): void {
  removeAllButNewest(kept, PRE_MIGRATION_PREFIX, SUFFIX, 1);
}

/**
 * Keeps `written`, the copy just written beside them, and the newest of the others up to `keep` in all. Only files with
 * the given prefix and suffix are touched. The timestamp makes name order time order, except after the clock was set
 * back, so `written` is kept by name rather than by order.
 */
function removeAllButNewest(written: string, prefix: string, suffix: string, keep: number): void {
  const folder = dirname(written);
  const others = readdirSync(folder)
    .filter((name) => name.startsWith(prefix) && name.endsWith(suffix) && name !== basename(written))
    .toSorted();
  for (const name of others.slice(0, Math.max(0, others.length - (keep - 1)))) rmSync(join(folder, name), { force: true });
}
