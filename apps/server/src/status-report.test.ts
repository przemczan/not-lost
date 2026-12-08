import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { insertSyncJob, insertSyncRun, migrate, openDatabase, setPoolProblem } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedDisk } from "./modules/disks/test-kit.ts";
import { writeStatus } from "./status-report.ts";

const SET_AT = "2026-03-01T00:00:00.000Z";
const NOW = new Date("2026-03-10T12:00:00.000Z");

let folder: string;
const databaseFile = (): string => join(folder, "notlost.db");

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "notlost-status-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function seed(): void {
  const database = openDatabase(databaseFile());
  try {
    migrate(database);
    seedDisk(database.db, { id: "d1", label: "Photos disk", serial: "S1", poolName: "notlost-photos", guid: "g1", poolId: "p1" });
    insertSyncJob(database.db, {
      share: { id: "s1", address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: SET_AT, updatedAt: SET_AT },
      job: {
        id: "j1",
        name: "Photos",
        shareId: "s1",
        sourceSubpath: "",
        poolId: "p1",
        destinationPath: "photos",
        excludes: [],
        schedule: { kind: "weekly", weekdays: [1, 3], time: "02:00" },
        scheduleSetAt: SET_AT,
        createdAt: SET_AT,
        updatedAt: SET_AT,
      },
    });
    insertSyncRun(database.db, {
      id: "r1",
      jobId: "j1",
      jobName: "Photos",
      poolId: "p1",
      poolName: "notlost-photos",
      diskLabel: "Photos disk",
      trigger: "manual",
      status: "running",
      step: "copying",
      queuedAt: "2026-03-10T11:00:00.000Z",
      startedAt: "2026-03-10T11:01:00.000Z",
      progressPercent: 42.4,
    });
  } finally {
    database.sqlite.close();
  }
}

function status(): string {
  const output = new PassThrough();
  const chunks: Buffer[] = [];
  output.on("data", (chunk: Buffer) => chunks.push(chunk));
  writeStatus(databaseFile(), output, { clock: () => NOW, timeZone: "Europe/Warsaw" });
  return Buffer.concat(chunks).toString("utf8");
}

describe("status", () => {
  it("shows the time zone, the disks, the jobs, the active runs and the next scheduled runs", () => {
    seed();
    const text = status();
    expect(text).toContain("Time zone: Europe/Warsaw (now 2026-03-10 13:00)");
    expect(text).toContain("Photos disk: pool notlost-photos, sleeps when idle");
    expect(text).toContain("Photos -> Photos disk: Mon, Wed at 02:00");
    expect(text).toContain("Photos on Photos disk: running (copying, 42%), manual, started 2026-03-10 12:01");
    // Tuesday 10 March: the next Wednesday, then each Monday and Wednesday; one job has one next run.
    expect(text).toContain("Next 5 scheduled runs\n  2026-03-11 02:00  Photos -> Photos disk");
  });

  it("shows a Disk's Pool's problem when the Disk has none of its own", () => {
    seed();
    const database = openDatabase(databaseFile());
    try {
      setPoolProblem(database.db, "p1", { code: "locked", message: "The pool is locked.", at: SET_AT });
    } finally {
      database.sqlite.close();
    }
    expect(status()).toContain("Photos disk: pool notlost-photos, sleeps when idle, problem: The pool is locked.");
  });

  it("says so when there is no database, without creating one", () => {
    expect(status()).toMatch(/There is no database at .*notlost\.db yet/);
    expect(existsSync(databaseFile())).toBe(false);
  });

  it("doesn't migrate a database the service hasn't updated", () => {
    openDatabase(databaseFile()).sqlite.close();
    expect(status()).toMatch(/waiting for an update/);
  });
});
