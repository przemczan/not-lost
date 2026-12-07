import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Database } from "@notlost/core";
import { eq, sessions } from "@notlost/core";
import type { Clock } from "../../clock.ts";

export const IDLE_TIMEOUT_MS = 7 * 24 * 60 * 60_000;
export const ABSOLUTE_TIMEOUT_MS = 30 * 24 * 60 * 60_000;
export const LAST_SEEN_INTERVAL_MS = 60_000;

export interface SessionsService {
  /** Starts a session and returns the cookie's token. */
  create(): string;
  /** Whether the token belongs to a live session; an expired one is deleted. */
  isSignedIn(token: string | undefined): boolean;
  revoke(token: string | undefined): void;
  revokeAll(): void;
}

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

export function createSessionsService(database: Database, clock: Clock): SessionsService {
  const { db } = database;
  return {
    create() {
      const token = randomBytes(32).toString("base64url");
      const now = clock().toISOString();
      db.insert(sessions)
        .values({ id: randomUUID(), tokenHash: hashToken(token), createdAt: now, lastSeenAt: now })
        .run();
      return token;
    },
    isSignedIn(token) {
      if (token === undefined || token === "") return false;
      const tokenHash = hashToken(token);
      const row = db.select().from(sessions).where(eq(sessions.tokenHash, tokenHash)).get();
      if (row === undefined) return false;
      const now = clock().getTime();
      const lastSeen = new Date(row.lastSeenAt).getTime();
      if (now - new Date(row.createdAt).getTime() >= ABSOLUTE_TIMEOUT_MS || now - lastSeen >= IDLE_TIMEOUT_MS) {
        db.delete(sessions).where(eq(sessions.id, row.id)).run();
        return false;
      }
      if (now - lastSeen >= LAST_SEEN_INTERVAL_MS) {
        db.update(sessions)
          .set({ lastSeenAt: new Date(now).toISOString() })
          .where(eq(sessions.id, row.id))
          .run();
      }
      return true;
    },
    revoke(token) {
      if (token === undefined || token === "") return;
      db.delete(sessions)
        .where(eq(sessions.tokenHash, hashToken(token)))
        .run();
    },
    revokeAll() {
      db.delete(sessions).run();
    },
  };
}
