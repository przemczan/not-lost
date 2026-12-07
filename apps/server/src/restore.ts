// `restore [--check] <name>`: puts a copy from `backups/` back as the database. The root wrapper stops the service
// first, so nothing else has the database open while the files are swapped.
import { closeSync, copyFileSync, existsSync, fsyncSync, lstatSync, openSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { openDatabase, type Database } from "@notlost/core";
import { z } from "zod";
import { backupsFolder, backupTimestamp, backUpTo } from "./backups.ts";
import { hasNewerSchema, hasNoMigrations } from "./migrations.ts";

export const PRE_RESTORE_NAME = "pre-restore.sqlite";

const integrityRowsSchema = z.array(z.object({ integrity_check: z.string() }));

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The backup's path; only a plain name of a regular file directly in `backups/` is accepted. */
function backupPath(databasePath: string, name: string): string {
  if (name === "" || name === "." || name === ".." || isAbsolute(name) || /[/\\]/.test(name)) {
    throw new Error(`"${name}" is not a backup name. Give the name of a file in ${backupsFolder(databasePath)}, without a folder.`);
  }
  const path = join(backupsFolder(databasePath), name);
  const stats = lstatSync(path, { throwIfNoEntry: false });
  if (stats === undefined) throw new Error(`There is no backup named ${name} in ${backupsFolder(databasePath)}.`);
  if (!stats.isFile()) throw new Error(`${name} in ${backupsFolder(databasePath)} is not a regular file.`);
  return path;
}

function integrityProblems(database: Database): string[] {
  const rows = integrityRowsSchema.parse(database.sqlite.pragma("integrity_check"));
  const results = rows.map((row) => row.integrity_check);
  return results.length === 1 && results[0] === "ok" ? [] : results;
}

function checkOpenBackup(database: Database, name: string): void {
  let problems: string[];
  try {
    problems = integrityProblems(database);
  } catch (error) {
    throw new Error(`${name} is damaged and can't be restored: ${errorMessage(error)}`, { cause: error });
  }
  if (problems.length > 0) {
    throw new Error(`${name} is damaged and can't be restored. SQLite's integrity check found:\n${problems.slice(0, 10).join("\n")}`);
  }
  if (hasNoMigrations(database)) throw new Error(`${name} is not a NotLost database.`);
  if (hasNewerSchema(database)) {
    throw new Error(`${name} was written by a newer version of NotLost. Update NotLost first, then restore it.`);
  }
}

/** Checks a backup can be restored: a sound SQLite file with a schema this release knows. Changes nothing. */
export function checkRestore(databasePath: string, name: string): void {
  const path = backupPath(databasePath, name);
  let database: Database;
  try {
    database = openDatabase(path, { readonly: true });
  } catch (error) {
    throw new Error(`${name} can't be opened as a database: ${errorMessage(error)}`, { cause: error });
  }
  try {
    checkOpenBackup(database, name);
  } finally {
    database.sqlite.close();
  }
}

/** Makes the file's contents, or the folder's entries, durable before the next step relies on them. */
function fsyncPath(path: string): void {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Saves the current database as `backups/pre-restore.sqlite`, replacing the one before only once the new one is whole. */
function saveCurrentDatabase(databasePath: string): void {
  if (!existsSync(databasePath)) return;
  const folder = backupsFolder(databasePath);
  const partial = `${PRE_RESTORE_NAME}.partial`;
  rmSync(join(folder, partial), { force: true });
  let current: Database;
  try {
    current = openDatabase(databasePath, { readonly: true });
  } catch (error) {
    throw new Error(
      `The current database can't be opened to save it as ${PRE_RESTORE_NAME}, so nothing was restored: ${errorMessage(error)}`,
      { cause: error },
    );
  }
  try {
    backUpTo(current.sqlite, folder, partial);
  } catch (error) {
    throw new Error(`The current database can't be saved as ${PRE_RESTORE_NAME}, so nothing was restored: ${errorMessage(error)}`, {
      cause: error,
    });
  } finally {
    current.sqlite.close();
  }
  renameSync(join(folder, partial), join(folder, PRE_RESTORE_NAME));
}

/**
 * Restores a backup over the database: checks it, copies it next to the database, saves the current database as
 * `backups/pre-restore.sqlite`, then swaps the copy in. The copy is taken first so `pre-restore.sqlite` itself can be
 * restored, which undoes a restore. The swap is a rename, so the database is always the old file or the new one.
 */
export function restoreBackup(databasePath: string, name: string, now: Date): void {
  checkRestore(databasePath, name);
  const folder = dirname(databasePath);
  const staged = join(folder, `.${basename(databasePath)}.restore-${backupTimestamp(now)}`);
  copyFileSync(backupPath(databasePath, name), staged);
  try {
    fsyncPath(staged);
    saveCurrentDatabase(databasePath);
    // The old database's WAL would be replayed onto the restored file; without the old file it has no meaning.
    rmSync(`${databasePath}-wal`, { force: true });
    rmSync(`${databasePath}-shm`, { force: true });
    renameSync(staged, databasePath);
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
  fsyncPath(folder);
}
