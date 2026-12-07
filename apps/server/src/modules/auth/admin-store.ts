import type { Database } from "@notlost/core";
import { admin, eq } from "@notlost/core";

export interface AdminRecord {
  readonly passwordHash: string | null;
  readonly failedSignIns: number;
  /** ISO UTC. */
  readonly pausedUntil: string | null;
}

const ADMIN_ID = 1;

export function readAdmin(database: Database): AdminRecord {
  const row = database.db.select().from(admin).where(eq(admin.id, ADMIN_ID)).get();
  return {
    passwordHash: row?.passwordHash ?? null,
    failedSignIns: row?.failedSignIns ?? 0,
    pausedUntil: row?.pausedUntil ?? null,
  };
}

/** Changes the sign-in counters, creating the admin row when it is missing. */
export function writeSignInState(database: Database, state: { failedSignIns: number; pausedUntil: string | null }): void {
  database.db
    .insert(admin)
    .values({ id: ADMIN_ID, ...state })
    .onConflictDoUpdate({ target: admin.id, set: state })
    .run();
}

/** Sets the password and lifts any pause. */
export function writePassword(database: Database, passwordHash: string, changedAt: string): void {
  const set = { passwordHash, passwordChangedAt: changedAt, failedSignIns: 0, pausedUntil: null };
  database.db
    .insert(admin)
    .values({ id: ADMIN_ID, ...set })
    .onConflictDoUpdate({ target: admin.id, set })
    .run();
}
