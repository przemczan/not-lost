import { migrate, openDatabase } from "@notlost/core";
import { systemClock } from "./clock.ts";
import { readFirstLine, readHidden } from "./cli-input.ts";
import { loadConfig } from "./config.ts";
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
  const database = openDatabase(loadConfig(process.env).databasePath);
  try {
    migrate(database);
    await resetAdminPassword(database, createPasswordHasher(), createSessionsService(database, systemClock), password, systemClock);
  } finally {
    database.sqlite.close();
  }
  process.stdout.write("The admin password is set. Every session is signed out.\n");
}

try {
  if (process.argv[2] !== "reset-admin") throw new Error("Usage: cli reset-admin");
  await resetAdmin();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
