// The server's one-shot entries, run by the root `notlost` command as the service user in the web
// unit's sandbox (platform 0005, 0010): each opens the database itself, so the server's code stays
// its only writer.
import { openDatabase } from "@notlost/core";
import { backUpScheduled, backUpWithConfig } from "./backups.ts";
import { systemClock } from "./clock.ts";
import { readFirstLine, readHidden } from "./cli-input.ts";
import { loadConfig } from "./config.ts";
import { createHelperClient } from "./helper/index.ts";
import { migrateWithBackup } from "./migrations.ts";
import {
  createPasswordHasher,
  createSessionsService,
  MIN_PASSWORD_LENGTH,
  PasswordTooShortError,
  resetAdminPassword,
} from "./modules/auth/index.ts";
import { runNasSyncImport } from "./modules/import/index.ts";
import { checkRestore, restoreBackup } from "./restore.ts";
import { writeStatus } from "./status-report.ts";

const USAGE = "Usage: cli reset-admin | backup [--with-config] | restore [--check] <name> | status | import-nas-sync";

async function readNewPassword(): Promise<string> {
  if (!process.stdin.isTTY) return readFirstLine(process.stdin);
  const password = await readHidden(`New password (at least ${MIN_PASSWORD_LENGTH} characters): `, process.stdin, process.stdout);
  // Refused before it is typed again, so the rule shows at once.
  if (password.length < MIN_PASSWORD_LENGTH) throw new PasswordTooShortError();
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

function backup(args: readonly string[]): void {
  const withConfig = args[0] === "--with-config";
  if (args.length > (withConfig ? 1 : 0)) throw new Error(USAGE);
  const { databasePath, configFilePath } = loadConfig(process.env);
  const database = openDatabase(databasePath, { readonly: true });
  try {
    const written = withConfig
      ? backUpWithConfig(database.sqlite, databasePath, configFilePath, systemClock())
      : [backUpScheduled(database.sqlite, databasePath, systemClock())];
    for (const path of written) process.stdout.write(`${path}\n`);
  } finally {
    database.sqlite.close();
  }
}

function restore(args: readonly string[]): void {
  const { databasePath } = loadConfig(process.env);
  if (args.length === 2 && args[0] === "--check" && args[1] !== undefined) {
    checkRestore(databasePath, args[1]);
    process.stdout.write(`${args[1]} passed the integrity and schema checks.\n`);
  } else if (args.length === 1 && args[0] !== undefined && args[0] !== "--check") {
    restoreBackup(databasePath, args[0], systemClock());
    process.stdout.write(`${args[0]} is restored.\n`);
  } else {
    throw new Error(USAGE);
  }
}

async function importNasSync(): Promise<void> {
  const config = loadConfig(process.env);
  process.exitCode = await runNasSyncImport({
    databasePath: config.databasePath,
    helper: createHelperClient({ socketPath: config.helperSocketPath }),
    clock: systemClock,
    input: process.stdin,
    output: process.stdout,
  });
}

try {
  const [command, ...args] = process.argv.slice(2);
  if (command === "reset-admin") await resetAdmin();
  else if (command === "backup") backup(args);
  else if (command === "restore") restore(args);
  else if (command === "status") writeStatus(loadConfig(process.env).databasePath, process.stdout);
  else if (command === "import-nas-sync") await importNasSync();
  else throw new Error(USAGE);
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
