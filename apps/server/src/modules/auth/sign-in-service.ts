import type { Database } from "@notlost/core";
import type { Clock } from "../../clock.ts";
import { readAdmin, writeSignInState } from "./admin-store.ts";
import type { PasswordHasher } from "./password-hasher.ts";

export const MAX_FAILED_SIGN_INS = 5;
export const PAUSE_MINUTES = 15;

export type SignInResult =
  | { readonly outcome: "signed-in" }
  | { readonly outcome: "wrong-password"; readonly triesLeft: number }
  | { readonly outcome: "paused"; readonly pausedUntil: string }
  | { readonly outcome: "password-not-set" };

export interface SignInService {
  signIn(password: string): Promise<SignInResult>;
  /** ISO UTC time the pause ends, or null when sign-in is not paused. */
  pausedUntil(): string | null;
  hasPassword(): boolean;
}

export function createSignInService(database: Database, hasher: PasswordHasher, clock: Clock): SignInService {
  // Checks run one at a time, so parallel guesses can't beat the counter.
  let queue: Promise<unknown> = Promise.resolve();

  const activePause = (): string | null => {
    const { pausedUntil } = readAdmin(database);
    return pausedUntil !== null && new Date(pausedUntil) > clock() ? pausedUntil : null;
  };

  async function check(password: string): Promise<SignInResult> {
    let record = readAdmin(database);
    const paused = activePause();
    if (paused !== null) return { outcome: "paused", pausedUntil: paused };
    if (record.pausedUntil !== null) {
      writeSignInState(database, { failedSignIns: 0, pausedUntil: null });
      record = { ...record, failedSignIns: 0, pausedUntil: null };
    }
    if (record.passwordHash === null) {
      await hasher.verifyDummy(password);
      return { outcome: "password-not-set" };
    }
    if (await hasher.verify(record.passwordHash, password)) {
      writeSignInState(database, { failedSignIns: 0, pausedUntil: null });
      return { outcome: "signed-in" };
    }
    const failedSignIns = record.failedSignIns + 1;
    const pausedUntil = failedSignIns >= MAX_FAILED_SIGN_INS ? new Date(clock().getTime() + PAUSE_MINUTES * 60_000).toISOString() : null;
    writeSignInState(database, { failedSignIns, pausedUntil });
    return { outcome: "wrong-password", triesLeft: Math.max(0, MAX_FAILED_SIGN_INS - failedSignIns) };
  }

  return {
    signIn(password) {
      const result = queue.then(() => check(password));
      queue = result.catch(() => undefined);
      return result;
    },
    pausedUntil: activePause,
    hasPassword: () => readAdmin(database).passwordHash !== null,
  };
}
