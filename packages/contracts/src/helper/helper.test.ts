import { describe, expect, it } from "vitest";
import {
  confirmationArgument,
  helperOperations,
  helperRequestSchema,
  isHelperOperation,
  newPoolNameSchema,
  newSnapshotNameSchema,
  poolNameSchema,
  relativePathSchema,
  replyLineSchema,
} from "./index.ts";

const handle = "6f1c3b0e-2d6a-4a53-9a43-5a8a1f0f7d11";
const entry = {
  name: "a.txt",
  nameIsUtf8: true,
  nameBase64: null,
  kind: "file",
  size: 3,
  modifiedAt: "2026-01-01T00:00:00.000Z",
  linkTarget: null,
  error: null,
};
const runResult = { exitCode: 0, cancelled: false, stats: { filesTransferred: 1, bytesTransferred: 3, filesDeleted: 0 }, failure: null };

describe("reply lines", () => {
  const samples: Record<string, unknown> = {
    result: { type: "result", result: { mounted: true } },
    error: { type: "error", code: "Busy", message: "In use." },
    run: { type: "run", handle },
    event: { type: "event", seq: 1, event: { type: "progress", bytes: 1, percent: 10, bytesPerSecond: 5 } },
    logEvent: { type: "event", seq: 2, event: { type: "log", kind: "copied", text: "a.txt" } },
    runEnd: { type: "end", result: runResult },
    entries: { type: "entries", entries: [entry] },
    entriesEnd: { type: "end", truncated: false, notInSnapshot: false },
    file: { type: "file", size: 10, range: { start: 2, length: 8 } },
  };

  it.each(Object.entries(samples))("parses a %s line", (_name, sample) => {
    expect(replyLineSchema.parse(sample)).toEqual(sample);
  });

  it("refuses an unknown type, an unknown code and extra keys", () => {
    expect(replyLineSchema.safeParse({ type: "nope" }).success).toBe(false);
    expect(replyLineSchema.safeParse({ type: "error", code: "Boom", message: "x" }).success).toBe(false);
    expect(replyLineSchema.safeParse({ type: "run", handle, extra: 1 }).success).toBe(false);
  });
});

describe("request", () => {
  it("needs an operation and arguments", () => {
    expect(helperRequestSchema.safeParse({ operation: "usb.list", arguments: {} }).success).toBe(true);
    expect(helperRequestSchema.safeParse({ operation: "usb.list" }).success).toBe(false);
    expect(helperRequestSchema.safeParse({ operation: "usb.list", arguments: [] }).success).toBe(false);
  });
});

describe("operations", () => {
  it("knows its own operations only", () => {
    expect(isHelperOperation("usb.bind")).toBe(true);
    expect(isHelperOperation("toString")).toBe(false);
    expect(isHelperOperation("rm.all")).toBe(false);
  });

  it("marks the changing operations", () => {
    const mutating = Object.entries(helperOperations)
      .filter(([, definition]) => definition.mutating)
      .map(([name]) => name);
    expect(mutating).toContain("zfs.destroySnapshots");
    expect(mutating).not.toContain("files.read");
    expect(mutating).not.toContain("secrets.encrypt");
  });

  it("refuses unknown arguments", () => {
    expect(helperOperations["usb.bind"].arguments.safeParse({ busId: "2-1", extra: 1 }).success).toBe(false);
  });
});

describe("names", () => {
  it("refuses a leading dash, NUL and an over-long pool name", () => {
    expect(poolNameSchema.safeParse("tank").success).toBe(true);
    expect(poolNameSchema.safeParse("-tank").success).toBe(false);
    expect(poolNameSchema.safeParse("ta\0nk").success).toBe(false);
    expect(poolNameSchema.safeParse("a".repeat(129)).success).toBe(false);
  });

  it.each(["mirror", "mirror2", "raidz1", "draid", "spares", "log", "cache", "special", "dedup", "c0t0d0"])(
    "refuses %j, which ZFS keeps, for a new pool",
    (name) => {
      expect(newPoolNameSchema.safeParse(name).success).toBe(false);
    },
  );

  it.each(["logs", "cachepool", "specials", "dedupe", "backup"])("takes %j for a new pool", (name) => {
    expect(newPoolNameSchema.safeParse(name).success).toBe(true);
  });

  it("accepts only the app's snapshot names for a new snapshot", () => {
    expect(newSnapshotNameSchema.safeParse("notlost-auto-20260101T000000Z").success).toBe(true);
    expect(newSnapshotNameSchema.safeParse("notlost-other-20260101T000000Z").success).toBe(false);
  });

  it("accepts Other snapshot names for hold, release and destroy, and refuses a leading dash", () => {
    const hold = helperOperations["zfs.hold"].arguments;
    expect(hold.safeParse({ dataset: "tank/backups", name: "autosnap_2026-01-01_00:00:00_daily" }).success).toBe(true);
    expect(hold.safeParse({ dataset: "tank/backups", name: "-r" }).success).toBe(false);
    expect(hold.safeParse({ dataset: "-r", name: "notlost-auto-20260101T000000Z" }).success).toBe(false);
    const destroy = helperOperations["zfs.destroySnapshots"].arguments;
    expect(destroy.safeParse({ targets: [{ dataset: "tank", name: "autosnap_1" }], dryRun: false }).success).toBe(true);
    expect(destroy.safeParse({ targets: [], dryRun: false }).success).toBe(false);
  });

  it("refuses .., empty parts and NUL in a path, and accepts the root", () => {
    expect(relativePathSchema.safeParse("").success).toBe(true);
    expect(relativePathSchema.safeParse("a/b").success).toBe(true);
    for (const bad of ["../a", "a/../b", "a//b", "/a", "a/", "a/./b", "a\0b"]) {
      expect(relativePathSchema.safeParse(bad).success, bad).toBe(false);
    }
  });
});

describe("confirmationArgument", () => {
  it("takes a UUID and typed text of at most 300 characters, and nothing else", () => {
    expect(confirmationArgument.safeParse({ id: handle, typed: "tank" }).success).toBe(true);
    expect(confirmationArgument.safeParse({ id: handle, typed: "x".repeat(300) }).success).toBe(true);
    expect(confirmationArgument.safeParse({ id: handle, typed: "x".repeat(301) }).success).toBe(false);
    expect(confirmationArgument.safeParse({ id: "not-a-uuid", typed: "tank" }).success).toBe(false);
    expect(confirmationArgument.safeParse({ id: handle, typed: "tank", phrase: "tank" }).success).toBe(false);
  });
});
