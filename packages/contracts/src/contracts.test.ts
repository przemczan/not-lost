import { describe, expect, it } from "vitest";
import {
  auditEntrySchema,
  auditQuerySchema,
  errorBodySchema,
  healthRoute,
  healthSchema,
  noticeSummarySchema,
  sessionStateSchema,
  signInPausedBodySchema,
  signInRequestSchema,
  wrongPasswordBodySchema,
} from "./index.ts";

describe("health contract", () => {
  it("describes GET /api/health", () => {
    expect(healthRoute.method).toBe("GET");
    expect(healthRoute.path).toBe("/api/health");
  });

  it("accepts the ok status and nothing else", () => {
    expect(healthSchema.parse({ status: "ok" })).toEqual({ status: "ok" });
    expect(healthSchema.safeParse({ status: "down" }).success).toBe(false);
    expect(healthSchema.safeParse({ status: "ok", extra: 1 }).success).toBe(false);
  });
});

describe("error body", () => {
  it("needs a code and a message", () => {
    expect(errorBodySchema.parse({ code: "not-found", message: "Not found." })).toEqual({ code: "not-found", message: "Not found." });
    expect(errorBodySchema.safeParse({ code: "not-found" }).success).toBe(false);
  });
});

describe("session contract", () => {
  it("parses the session state", () => {
    const state = { signedIn: false, pausedUntil: "2026-01-01T10:15:00.000Z", passwordSet: true };
    expect(sessionStateSchema.parse(state)).toEqual(state);
    expect(sessionStateSchema.safeParse({ ...state, pausedUntil: "soon" }).success).toBe(false);
    expect(sessionStateSchema.safeParse({ signedIn: true }).success).toBe(false);
  });

  it("needs a password to sign in", () => {
    expect(signInRequestSchema.parse({ password: "x" })).toEqual({ password: "x" });
    expect(signInRequestSchema.safeParse({ password: "" }).success).toBe(false);
    expect(signInRequestSchema.safeParse({}).success).toBe(false);
  });

  it("describes the sign-in errors", () => {
    expect(wrongPasswordBodySchema.parse({ code: "wrong-password", message: "No.", triesLeft: 3 }).triesLeft).toBe(3);
    expect(wrongPasswordBodySchema.safeParse({ code: "wrong-password", message: "No." }).success).toBe(false);
    expect(
      signInPausedBodySchema.safeParse({ code: "sign-in-paused", message: "Wait.", pausedUntil: "2026-01-01T10:15:00.000Z" }).success,
    ).toBe(true);
    expect(signInPausedBodySchema.safeParse({ code: "sign-in-paused", message: "Wait." }).success).toBe(false);
  });
});

describe("audit contract", () => {
  const entry = {
    id: 1,
    at: "2026-01-01T10:00:00.000Z",
    who: "admin",
    action: "snapshot-remove",
    disk: { id: "d1", name: "Backup" },
    result: "succeeded",
    detail: "Removed snapshot 2025-12-31",
  };

  it("parses an entry, with or without a disk", () => {
    expect(auditEntrySchema.parse(entry)).toEqual(entry);
    expect(auditEntrySchema.parse({ ...entry, disk: null }).disk).toBeNull();
  });

  it("rejects an unknown action or result", () => {
    expect(auditEntrySchema.safeParse({ ...entry, action: "format-disk" }).success).toBe(false);
    expect(auditEntrySchema.safeParse({ ...entry, result: "maybe" }).success).toBe(false);
  });

  it("reads the page and filter from the query", () => {
    expect(auditQuerySchema.parse({})).toEqual({ page: 1 });
    expect(auditQuerySchema.parse({ page: "2", diskId: "d1" })).toEqual({ page: 2, diskId: "d1" });
    expect(auditQuerySchema.safeParse({ page: "0" }).success).toBe(false);
  });
});

describe("notices contract", () => {
  it("counts unseen notices", () => {
    expect(noticeSummarySchema.parse({ unseen: 2 })).toEqual({ unseen: 2 });
    expect(noticeSummarySchema.safeParse({ unseen: -1 }).success).toBe(false);
  });
});
