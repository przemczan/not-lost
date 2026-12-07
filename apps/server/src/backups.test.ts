import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultMigrationsFolder, openDatabase, type Database } from "@notlost/core";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backUpScheduled, backupsFolder, backupTimestamp, backUpWithConfig } from "./backups.ts";
import { hasPendingMigrations, migrateWithBackup } from "./migrations.ts";
import { notifyReady } from "./ready.ts";

let folder: string;
let database: Database | undefined;
const databaseFile = (): string => join(folder, "notlost.db");
const backupNames = (): string[] => readdirSync(backupsFolder(databaseFile())).toSorted();
const at = (iso: string) => () => new Date(iso);

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "notlost-backups-"));
});

afterEach(() => {
  database?.sqlite.close();
  database = undefined;
  rmSync(folder, { recursive: true, force: true });
});

/** The real migrations folder cut down to its first migration: a database migrated with it is one version behind. */
function oneMigrationFolder(): string {
  const cut = join(folder, "migrations");
  mkdirSync(join(cut, "meta"), { recursive: true });
  const journal = z
    .looseObject({ entries: z.array(z.looseObject({ tag: z.string() })) })
    .parse(JSON.parse(readFileSync(join(defaultMigrationsFolder, "meta", "_journal.json"), "utf8")));
  const first = journal.entries.slice(0, 1);
  writeFileSync(join(cut, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: first }));
  for (const { tag } of first) copyFileSync(join(defaultMigrationsFolder, `${tag}.sql`), join(cut, `${tag}.sql`));
  return cut;
}

function open(): Database {
  database = openDatabase(databaseFile());
  return database;
}

describe("backupTimestamp", () => {
  it("is file-name safe and sorts as time does", () => {
    expect(backupTimestamp(new Date("2026-12-07T10:15:00.123Z"))).toBe("20261207T101500Z");
    expect(backupTimestamp(new Date("2026-12-07T10:15:01Z")) > backupTimestamp(new Date("2026-12-07T10:15:00Z"))).toBe(true);
  });
});

describe("pre-migration backup", () => {
  it("writes none for a brand-new database", () => {
    migrateWithBackup(open(), databaseFile(), at("2026-12-07T10:00:00Z"));
    expect(existsSync(backupsFolder(databaseFile()))).toBe(false);
  });

  it("writes none when nothing is pending", () => {
    const db = open();
    migrateWithBackup(db, databaseFile(), at("2026-12-07T10:00:00Z"));
    migrateWithBackup(db, databaseFile(), at("2026-12-07T11:00:00Z"));
    expect(existsSync(backupsFolder(databaseFile()))).toBe(false);
  });

  it("copies the database before a pending migration and keeps only the newest copy", () => {
    const db = open();
    const behind = oneMigrationFolder();
    migrateWithBackup(db, databaseFile(), at("2026-12-07T10:00:00Z"), behind);
    expect(existsSync(backupsFolder(databaseFile()))).toBe(false);
    mkdirSync(backupsFolder(databaseFile()), { recursive: true });
    writeFileSync(join(backupsFolder(databaseFile()), "pre-migration-20250101T000000Z.sqlite"), "");

    migrateWithBackup(db, databaseFile(), at("2026-12-07T11:00:00Z"));
    expect(backupNames()).toEqual(["pre-migration-20261207T110000Z.sqlite"]);
  });

  it("keeps the copy just taken when the clock was set back, and leaves no partial file", () => {
    const db = open();
    migrateWithBackup(db, databaseFile(), at("2026-12-07T10:00:00Z"), oneMigrationFolder());
    mkdirSync(backupsFolder(databaseFile()), { recursive: true });
    writeFileSync(join(backupsFolder(databaseFile()), "pre-migration-20261201T000000Z.sqlite"), "");

    migrateWithBackup(db, databaseFile(), at("2000-01-01T00:00:00Z"));
    expect(backupNames()).toEqual(["pre-migration-20000101T000000Z.sqlite"]);
  });
});

describe("scheduled backup", () => {
  it("keeps the newest 7 and never touches pre-migration files", () => {
    const db = open();
    migrateWithBackup(db, databaseFile(), at("2026-12-07T10:00:00Z"));
    backUpScheduled(db.sqlite, databaseFile(), new Date(Date.UTC(2026, 10, 30)));
    expect(statSync(backupsFolder(databaseFile())).mode & 0o777).toBe(0o700);
    writeFileSync(join(backupsFolder(databaseFile()), "pre-migration-20200101T000000Z.sqlite"), "");
    for (let day = 1; day <= 9; day += 1) {
      backUpScheduled(db.sqlite, databaseFile(), new Date(Date.UTC(2026, 11, day)));
    }
    const names = backupNames();
    expect(names.filter((name) => name.startsWith("notlost-"))).toEqual(
      [3, 4, 5, 6, 7, 8, 9].map((day) => `notlost-202612${String(day).padStart(2, "0")}T000000Z.sqlite`),
    );
    expect(names).toContain("pre-migration-20200101T000000Z.sqlite");

    const setBack = backUpScheduled(db.sqlite, databaseFile(), new Date("2000-01-01T00:00:00Z"));
    expect(backupNames().filter((name) => name.startsWith("notlost-"))).toEqual([
      "notlost-20000101T000000Z.sqlite",
      ...[4, 5, 6, 7, 8, 9].map((day) => `notlost-202612${String(day).padStart(2, "0")}T000000Z.sqlite`),
    ]);
    expect(existsSync(setBack)).toBe(true);
  });

  it("copies the database through a read-only connection, as `cli.js backup` opens it", () => {
    migrateWithBackup(open(), databaseFile(), at("2026-12-07T10:00:00Z"));
    const reader = openDatabase(databaseFile(), { readonly: true });
    try {
      const path = backUpScheduled(reader.sqlite, databaseFile(), new Date("2026-12-07T11:00:00Z"));
      const copy = openDatabase(path, { readonly: true });
      try {
        expect(hasPendingMigrations(copy)).toBe(false);
      } finally {
        copy.sqlite.close();
      }
    } finally {
      reader.sqlite.close();
    }
  });
});

describe("backup with the settings file", () => {
  it("copies both under one timestamp, the settings for their owner only, and keeps the newest 7 of each", () => {
    const db = open();
    migrateWithBackup(db, databaseFile(), at("2026-12-07T10:00:00Z"));
    const configFile = join(folder, "config.env");
    writeFileSync(configFile, "NOTLOST_SECRETS_KEY=abc\n", { mode: 0o644 });
    const first = backUpWithConfig(db.sqlite, databaseFile(), configFile, new Date(Date.UTC(2026, 11, 1)));
    expect(first).toEqual([
      join(backupsFolder(databaseFile()), "notlost-20261201T000000Z.sqlite"),
      join(backupsFolder(databaseFile()), "notlost-20261201T000000Z.config.env"),
    ]);
    expect(readFileSync(first[1] ?? "", "utf8")).toBe("NOTLOST_SECRETS_KEY=abc\n");
    expect(statSync(first[1] ?? "").mode & 0o777).toBe(0o600);
    for (let day = 2; day <= 9; day += 1) {
      backUpWithConfig(db.sqlite, databaseFile(), configFile, new Date(Date.UTC(2026, 11, day)));
    }
    const days = [3, 4, 5, 6, 7, 8, 9].map((day) => `notlost-202612${String(day).padStart(2, "0")}T000000Z`);
    expect(backupNames().filter((name) => name.endsWith(".sqlite"))).toEqual(days.map((name) => `${name}.sqlite`));
    expect(backupNames().filter((name) => name.endsWith(".config.env"))).toEqual(days.map((name) => `${name}.config.env`));
  });
});

describe("notifyReady", () => {
  it("runs systemd-notify only when NOTIFY_SOCKET is set", async () => {
    const calls: string[][] = [];
    const run = (file: string, args: readonly string[]): Promise<void> => {
      calls.push([file, ...args]);
      return Promise.resolve();
    };
    await notifyReady({}, run);
    expect(calls).toEqual([]);
    await notifyReady({ NOTIFY_SOCKET: "/run/systemd/notify" }, run);
    expect(calls).toEqual([["systemd-notify", "--ready"]]);
  });

  it("fails when the notification fails", async () => {
    await expect(notifyReady({ NOTIFY_SOCKET: "/x" }, () => Promise.reject(new Error("no notify")))).rejects.toThrow("no notify");
  });
});
