import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultMigrationsFolder } from "./database.ts";
import { getHealth, IN_MEMORY, migrate, openDatabase, recordHealth, schemaInfo } from "./index.ts";
import { disks } from "./schema.ts";

let directory = "";

/** Drizzle's `meta/_journal.json`, as far as these tests read it. */
function isJournal(value: unknown): value is { entries: { tag: string }[] } {
  return typeof value === "object" && value !== null && "entries" in value && Array.isArray(value.entries);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-core-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("migrate", () => {
  it("applies the generated migrations to an in-memory database", () => {
    const database = openDatabase(IN_MEMORY);
    migrate(database);

    database.db.insert(schemaInfo).values({ key: "created-by", value: "test" }).run();
    expect(database.db.select().from(schemaInfo).all()).toEqual([{ key: "created-by", value: "test" }]);
    database.sqlite.close();
  });

  it("can run again without changing anything", () => {
    const database = openDatabase(IN_MEMORY);
    migrate(database);
    expect(() => {
      migrate(database);
    }).not.toThrow();
    database.sqlite.close();
  });

  it("turns spin-down on for a disk saved before the setting existed", () => {
    const before = join(directory, "drizzle");
    cpSync(defaultMigrationsFolder, before, { recursive: true });
    const journalPath = join(before, "meta", "_journal.json");
    const journal: unknown = JSON.parse(readFileSync(journalPath, "utf8"));
    if (!isJournal(journal)) throw new Error("The migration journal has no entries.");
    journal.entries = journal.entries.filter((entry) => entry.tag < "0009");
    writeFileSync(journalPath, JSON.stringify(journal));
    const database = openDatabase(IN_MEMORY);
    migrate(database, before);
    database.sqlite
      .prepare(
        `INSERT INTO disks (id, label, usb_vendor, usb_product, usb_serial, usb_port, created_at, updated_at)
         VALUES ('d1', 'Old', '1058', '2621', 'WX12', '2-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run();

    migrate(database);

    expect(database.db.select({ spinDownOnSleep: disks.spinDownOnSleep }).from(disks).all()).toEqual([{ spinDownOnSleep: true }]);
    database.sqlite.close();
  });

  it("adds an empty health table, so a disk saved before it has no health yet", () => {
    const before = join(directory, "drizzle");
    cpSync(defaultMigrationsFolder, before, { recursive: true });
    const journalPath = join(before, "meta", "_journal.json");
    const journal: unknown = JSON.parse(readFileSync(journalPath, "utf8"));
    if (!isJournal(journal)) throw new Error("The migration journal has no entries.");
    journal.entries = journal.entries.filter((entry) => entry.tag < "0010");
    writeFileSync(journalPath, JSON.stringify(journal));
    const database = openDatabase(IN_MEMORY);
    migrate(database, before);
    database.sqlite
      .prepare(
        `INSERT INTO disks (id, label, usb_vendor, usb_product, usb_serial, usb_port, created_at, updated_at)
         VALUES ('d1', 'Old', '1058', '2621', 'WX12', '2-1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run();

    migrate(database);

    expect(getHealth(database.db, "d1")).toBeNull();
    recordHealth(database.db, "d1", { report: null, unavailableReason: "no data", readAt: "2026-01-02T00:00:00.000Z" });
    expect(getHealth(database.db, "d1")).toMatchObject({ unavailableReason: "no data" });
    database.sqlite.close();
  });
});

describe("openDatabase", () => {
  it("creates the file in WAL mode with foreign keys on", () => {
    const database = openDatabase(join(directory, "data", "notlost.db"));

    expect(database.sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
    expect(database.sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
    database.sqlite.close();
  });

  it("refuses writes when opened read-only", () => {
    const path = join(directory, "notlost.db");
    const writer = openDatabase(path);
    migrate(writer);
    writer.sqlite.close();

    const reader = openDatabase(path, { readonly: true });
    expect(reader.db.select().from(schemaInfo).all()).toEqual([]);
    expect(() => reader.db.insert(schemaInfo).values({ key: "k", value: "v" }).run()).toThrow(/readonly/i);
    reader.sqlite.close();
  });
});
