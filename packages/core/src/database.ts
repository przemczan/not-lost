import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import BetterSqlite3 from "better-sqlite3";
import type { RunResult } from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate as applyMigrations } from "drizzle-orm/better-sqlite3/migrator";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";

export type Sqlite = BetterSqlite3.Database;
export type Db = BetterSQLite3Database;
/** The database or a transaction on it. */
export type Executor = BaseSQLiteDatabase<"sync", RunResult>;

/** The open database: the raw better-sqlite3 handle and its Drizzle wrapper. */
export interface Database {
  readonly sqlite: Sqlite;
  readonly db: Db;
}

export interface OpenDatabaseOptions {
  /** Opens the file for reading only, as the helper does: every write is refused. */
  readonly readonly?: boolean;
}

export const IN_MEMORY = ":memory:";

/** `packages/core/drizzle`, the same depth from `src/` and `dist/`. */
export const defaultMigrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));

/**
 * Opens the SQLite file in WAL mode with foreign keys on. A writable open creates the file and its
 * folder when they are missing; a read-only open needs the file to exist.
 */
export function openDatabase(path: string, options: OpenDatabaseOptions = {}): Database {
  const readonly = options.readonly ?? false;
  if (!readonly && path !== IN_MEMORY) mkdirSync(dirname(path), { recursive: true });
  const sqlite = new BetterSqlite3(path, { readonly });
  try {
    // A read-only handle cannot change the journal mode; it follows the one the writer set.
    if (!readonly) sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");
    sqlite.pragma("busy_timeout = 5000");
  } catch (error) {
    sqlite.close();
    throw error;
  }
  return { sqlite, db: drizzle({ client: sqlite }) };
}

/**
 * Applies the generated SQL migrations that the database has not applied yet, in one transaction.
 *
 * Foreign keys are off while they run, as SQLite's table-rebuild procedure asks: Drizzle's migrator wraps every
 * migration in one transaction, where the migrations' own `PRAGMA foreign_keys=OFF` does nothing, so dropping a
 * rebuilt parent table would otherwise cascade into its children. The keys are checked once the migrations are
 * applied, so a migration that left a dangling row stops the start; the backup taken before it restores the old state.
 */
export function migrate(database: Database, migrationsFolder: string = defaultMigrationsFolder): void {
  const { sqlite } = database;
  const foreignKeysWereOn = sqlite.pragma("foreign_keys", { simple: true }) === 1;
  sqlite.pragma("foreign_keys = OFF");
  try {
    applyMigrations(database.db, { migrationsFolder });
  } finally {
    if (foreignKeysWereOn) sqlite.pragma("foreign_keys = ON");
  }
  const checked: unknown = sqlite.pragma("foreign_key_check");
  const dangling: unknown[] = Array.isArray(checked) ? checked : [];
  if (dangling.length > 0) {
    throw new Error(`The migrations left rows whose foreign keys point nowhere: ${JSON.stringify(dangling.slice(0, 5))}`);
  }
}
