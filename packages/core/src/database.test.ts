import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IN_MEMORY, migrate, openDatabase, schemaInfo } from "./index.ts";

let directory = "";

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
