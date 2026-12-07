import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defaultMigrationsFolder, IN_MEMORY, migrate, type Database } from "@notlost/core";
import { z } from "zod";
import { backUpBeforeMigration, removeOlderPreMigrationBackups } from "./backups.ts";
import type { Clock } from "./clock.ts";

const journalSchema = z.object({ entries: z.array(z.object({ when: z.number() })) });
const lastAppliedSchema = z.object({ last: z.number().nullable() });

function journalTimes(migrationsFolder: string): number[] {
  const journal = journalSchema.parse(JSON.parse(readFileSync(join(migrationsFolder, "meta", "_journal.json"), "utf8")));
  return journal.entries.map((entry) => entry.when);
}

/** Drizzle applies every migration newer than the last one it recorded. */
function lastAppliedTime(database: Database): number {
  const table = database.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'").get();
  if (table === undefined) return -1;
  const row = lastAppliedSchema.parse(database.sqlite.prepare("SELECT max(created_at) AS last FROM __drizzle_migrations").get());
  return row.last ?? -1;
}

function hasUserTables(database: Database): boolean {
  return database.sqlite.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").get() !== undefined;
}

export function hasPendingMigrations(database: Database, migrationsFolder: string = defaultMigrationsFolder): boolean {
  const applied = lastAppliedTime(database);
  return journalTimes(migrationsFolder).some((when) => when > applied);
}

/** No migration recorded at all: not a database NotLost has ever migrated. */
export function hasNoMigrations(database: Database): boolean {
  return lastAppliedTime(database) === -1;
}

/** A newer release applied a migration this one doesn't ship, so this release may not understand its tables. */
export function hasNewerSchema(database: Database, migrationsFolder: string = defaultMigrationsFolder): boolean {
  return lastAppliedTime(database) > Math.max(-1, ...journalTimes(migrationsFolder));
}

/**
 * Applies the pending migrations. Before that it saves a copy of the database in `backups/`, and after a
 * successful migration it removes the older pre-migration copies. A brand-new database with no tables has
 * nothing worth saving, and an in-memory one has nowhere to save to; both are migrated without a copy.
 */
export function migrateWithBackup(
  database: Database,
  databasePath: string,
  clock: Clock,
  migrationsFolder: string = defaultMigrationsFolder,
): void {
  const needsBackup = databasePath !== IN_MEMORY && hasUserTables(database) && hasPendingMigrations(database, migrationsFolder);
  const backup = needsBackup ? backUpBeforeMigration(database.sqlite, databasePath, clock()) : null;
  migrate(database, migrationsFolder);
  if (backup !== null) removeOlderPreMigrationBackups(backup);
}
