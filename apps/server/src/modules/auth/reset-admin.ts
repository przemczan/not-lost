import type { Database } from "@notlost/core";
import type { Clock } from "../../clock.ts";
import { writePassword } from "./admin-store.ts";
import type { PasswordHasher } from "./password-hasher.ts";
import type { SessionsService } from "./sessions-service.ts";

export const MIN_PASSWORD_LENGTH = 12;

export class PasswordTooShortError extends Error {
  constructor() {
    super(`The password must be at least ${MIN_PASSWORD_LENGTH} characters long.`);
  }
}

/** Sets a new admin password, lifts any sign-in pause and signs the admin out everywhere. Writes no audit entry. */
export async function resetAdminPassword(
  database: Database,
  hasher: PasswordHasher,
  sessions: SessionsService,
  password: string,
  clock: Clock,
): Promise<void> {
  if (password.length < MIN_PASSWORD_LENGTH) throw new PasswordTooShortError();
  const passwordHash = await hasher.hash(password);
  writePassword(database, passwordHash, clock().toISOString());
  sessions.revokeAll();
}
