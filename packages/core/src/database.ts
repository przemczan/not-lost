import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import BetterSqlite3 from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate as applyMigrations } from "drizzle-orm/better-sqlite3/migrator";

export type Sqlite = BetterSqlite3.Database;
export type Db = BetterSQLite3Database;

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

/** Applies the generated SQL migrations that the database has not applied yet. */
export function migrate(database: Database, migrationsFolder: string = defaultMigrationsFolder): void {
  applyMigrations(database.db, { migrationsFolder });
}
