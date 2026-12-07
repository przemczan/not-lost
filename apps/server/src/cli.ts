import { openDatabase } from "@notlost/core";
import { backUpScheduled } from "./backups.ts";
import { systemClock } from "./clock.ts";
import { readFirstLine, readHidden } from "./cli-input.ts";
import { loadConfig } from "./config.ts";
import { migrateWithBackup } from "./migrations.ts";
import { createPasswordHasher, createSessionsService, resetAdminPassword } from "./modules/auth/index.ts";

async function readNewPassword(): Promise<string> {
  if (!process.stdin.isTTY) return readFirstLine(process.stdin);
  const password = await readHidden("New password: ", process.stdin, process.stdout);
  const again = await readHidden("New password again: ", process.stdin, process.stdout);
  if (password !== again) throw new Error("The two passwords are not the same.");
  return password;
}

async function resetAdmin(): Promise<void> {
  const password = await readNewPassword();
  const { databasePath } = loadConfig(process.env);
  const database = openDatabase(databasePath);
  try {
    migrateWithBackup(database, databasePath, systemClock);
    await resetAdminPassword(database, createPasswordHasher(), createSessionsService(database, systemClock), password, systemClock);
  } finally {
    database.sqlite.close();
  }
  process.stdout.write("The admin password is set. Every session is signed out.\n");
}

function backup(): void {
  const { databasePath } = loadConfig(process.env);
  const database = openDatabase(databasePath, { readonly: true });
  try {
    process.stdout.write(`${backUpScheduled(database.sqlite, databasePath, systemClock())}\n`);
  } finally {
    database.sqlite.close();
  }
}

try {
  const command = process.argv[2];
  if (command === "reset-admin") await resetAdmin();
  else if (command === "backup") backup();
  else throw new Error("Usage: cli reset-admin | backup");
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
