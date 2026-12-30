import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultMigrationsFolder } from "./database.ts";
import { getHealth, IN_MEMORY, listRunLog, migrate, openDatabase, recordHealth, schemaInfo, type Database } from "./index.ts";
import { disks } from "./schema.ts";

let directory = "";

/** Drizzle's `meta/_journal.json`, as far as these tests read it. */
function isJournal(value: unknown): value is { entries: { tag: string }[] } {
  return typeof value === "object" && value !== null && "entries" in value && Array.isArray(value.entries);
}

/** A database migrated up to, not including, the migration whose tag starts with `tag`. */
function migratedBefore(tag: string): Database {
  const before = join(directory, "drizzle");
  cpSync(defaultMigrationsFolder, before, { recursive: true });
  const journalPath = join(before, "meta", "_journal.json");
  const journal: unknown = JSON.parse(readFileSync(journalPath, "utf8"));
  if (!isJournal(journal)) throw new Error("The migration journal has no entries.");
  journal.entries = journal.entries.filter((entry) => entry.tag < tag);
  writeFileSync(journalPath, JSON.stringify(journal));
  const database = openDatabase(IN_MEMORY);
  migrate(database, before);
  return database;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-core-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

type Row = Record<string, unknown>;

function isRow(value: unknown): value is Row {
  return typeof value === "object" && value !== null;
}

/** The rows a raw query returns, by column name. */
function rows(database: Database, query: string): Row[] {
  return database.sqlite
    .prepare(query)
    .all()
    .filter((row) => isRow(row));
}

function tableNames(database: Database): string[] {
  return rows(database, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((row) => String(row["name"]));
}

function columnNames(database: Database, table: string): string[] {
  return rows(database, `SELECT name FROM pragma_table_info('${table}')`).map((row) => String(row["name"]));
}

/** Every row of every table, to compare a database before and after. */
function dump(database: Database): Record<string, Record<string, unknown>[]> {
  return Object.fromEntries(tableNames(database).map((table) => [table, rows(database, `SELECT * FROM "${table}" ORDER BY rowid`)]));
}

/** The Pool each disk moved to, by disk id. */
function poolOfDisk(database: Database): Map<string, Record<string, unknown>> {
  return new Map(
    rows(database, "SELECT pool_members.disk_id AS disk, pools.* FROM pool_members JOIN pools ON pools.id = pool_members.pool_id").map(
      (row) => [String(row["disk"]), row],
    ),
  );
}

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
    const database = migratedBefore("0009");
    database.sqlite
      .prepare(
        `INSERT INTO disks (id, label, usb_vendor, usb_product, usb_serial, usb_port, pool_name, pool_guid, created_at, updated_at)
         VALUES ('d1', 'Old', '1058', '2621', 'WX12', '2-1', 'tank', '111', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run();

    migrate(database);

    expect(database.db.select({ spinDownOnSleep: disks.spinDownOnSleep }).from(disks).all()).toEqual([{ spinDownOnSleep: true }]);
    database.sqlite.close();
  });

  it("adds an empty health table, so a disk saved before it has no health yet", () => {
    const database = migratedBefore("0010");
    database.sqlite
      .prepare(
        `INSERT INTO disks (id, label, usb_vendor, usb_product, usb_serial, usb_port, pool_name, pool_guid, created_at, updated_at)
         VALUES ('d1', 'Old', '1058', '2621', 'WX12', '2-1', 'tank', '111', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run();

    migrate(database);

    expect(getHealth(database.db, "d1")).toBeNull();
    recordHealth(database.db, "d1", { report: null, unavailableReason: "no data", readAt: "2026-01-02T00:00:00.000Z" });
    expect(getHealth(database.db, "d1")).toMatchObject({ unavailableReason: "no data" });
    database.sqlite.close();
  });
});

describe("migration 0011: disks and pools", () => {
  const T0 = "2026-01-01T00:00:00.000Z";
  const T1 = "2026-01-02T00:00:00.000Z";
  const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  function insertDisk(
    database: Database,
    values: { id: string; label: string; poolName: string | null; poolGuid: string | null; problemCode?: string },
  ): void {
    database.sqlite
      .prepare(
        `INSERT INTO disks (id, label, usb_vendor, usb_product, usb_serial, usb_port, pool_name, pool_guid, problem_code, problem_message, problem_at, created_at, updated_at)
         VALUES (@id, @label, '1058', '2621', @id, '2-1', @poolName, @poolGuid, @problemCode, @problemMessage, @problemAt, '${T0}', '${T0}')`,
      )
      .run({
        problemCode: null,
        ...values,
        problemMessage: values.problemCode === undefined ? null : `message ${values.problemCode}`,
        problemAt: values.problemCode === undefined ? null : T1,
      });
  }

  /** A database at 0010 with disks, their policies, jobs, runs with their logs, health and an audit entry. */
  function seeded(): Database {
    const database = migratedBefore("0011");
    database.sqlite
      .prepare(
        `INSERT INTO disks (id, label, usb_vendor, usb_product, usb_serial, usb_port, usb_model, size_bytes, pool_name, pool_guid,
           sleep_when_idle, spin_down_on_sleep, last_woken_at, problem_code, problem_message, problem_at,
           pool_size_bytes, pool_allocated_bytes, space_at, retention_days, retention_weeks, retention_months, retention_years,
           created_at, updated_at)
         VALUES ('d1', 'Photos', '1058', '2621', 'WX12', '2-1.3', 'Elements', 4000, 'tank', '111',
           0, 0, '${T1}', 'export-failed', 'pool is busy', '${T1}',
           1000, 400, '${T1}', 1, 2, 3, 4,
           '${T0}', '${T1}')`,
      )
      .run();
    insertDisk(database, { id: "d2", label: "Archive", poolName: "archive", poolGuid: "222", problemCode: "failed" });
    insertDisk(database, { id: "d3", label: "Third", poolName: "third", poolGuid: "333", problemCode: "pool-in-use-elsewhere" });
    insertDisk(database, { id: "d4", label: "Fourth", poolName: "fourth", poolGuid: "444", problemCode: "locked" });
    insertDisk(database, { id: "d5", label: "Fifth", poolName: "fifth", poolGuid: "555", problemCode: "not-ready" });
    insertDisk(database, { id: "d6", label: "Sixth", poolName: "sixth", poolGuid: "666" });
    database.sqlite.exec(`
      INSERT INTO disk_health (disk_id, report, unavailable_reason, read_at) VALUES ('d1', '{"passed":true}', NULL, '${T1}');
      INSERT INTO dataset_retention (disk_id, dataset_path, days, weeks, months, years, created_at, updated_at) VALUES
        ('d1', 'backups', 0, 0, 12, 5, '${T0}', '${T0}'),
        ('d1', 'backups/photos', 1, 0, 0, 0, '${T0}', '${T0}'),
        ('d2', 'backups', 3, 0, 0, 0, '${T0}', '${T0}');
      INSERT INTO smb_shares (id, address, username, encrypted_password, created_at, updated_at) VALUES
        ('s1', '//nas/photos', 'me', 'blob', '${T0}', '${T0}'),
        ('s2', '//nas/archive', 'me', 'blob', '${T0}', '${T0}');
      INSERT INTO sync_jobs (id, name, share_id, source_subpath, disk_id, destination_path, mirror, excludes, enabled, schedule, schedule_set_at, created_at, updated_at) VALUES
        ('j1', 'Photos', 's1', '', 'd1', 'backups/photos', 1, '["*.tmp"]', 1, '{"kind":"daily","time":"02:00"}', '${T0}', '${T0}', '${T0}'),
        ('j2', 'Archive', 's2', 'docs', 'd2', 'backups/archive', 0, '[]', 0, NULL, NULL, '${T0}', '${T0}');
      INSERT INTO sync_runs (id, job_id, job_name, disk_id, disk_label, trigger, status, step, queued_at, started_at, ended_at, scheduled_for, log_seq) VALUES
        ('r-ended', 'j1', 'Photos', 'd1', 'Photos', 'schedule', 'succeeded', NULL, '${T0}', '${T0}', '${T1}', '${T0}', 2),
        ('r-running', 'j1', 'Photos', 'd1', 'Photos', 'manual', 'running', 'copying', '${T1}', '${T1}', NULL, NULL, 1),
        ('r-queued', 'j2', 'Archive', 'd2', 'Archive', 'manual', 'queued', 'queued', '${T1}', NULL, NULL, NULL, 0),
        ('r-orphan', NULL, 'Deleted job', 'd2', 'Archive', 'manual', 'failed', NULL, '${T0}', '${T0}', '${T0}', NULL, 1);
      INSERT INTO sync_run_log (run_id, seq, at, kind, text) VALUES
        ('r-ended', 1, '${T0}', 'info', 'start'),
        ('r-ended', 2, '${T1}', 'copied', 'a.jpg'),
        ('r-running', 1, '${T1}', 'info', 'start'),
        ('r-orphan', 1, '${T0}', 'error', 'boom');
      INSERT INTO audit_entries (at, who, action, disk_id, disk_name, result, detail) VALUES ('${T0}', 'admin', 'disk.add', 'd1', 'Photos', 'ok', '');
    `);
    return database;
  }

  it("keeps each disk and gives it a new Single Pool with its name, GUID, space and policy, and one member", () => {
    const database = seeded();
    const before = rows(database, "SELECT * FROM disks ORDER BY id");

    migrate(database);

    expect(
      database.db
        .select()
        .from(disks)
        .all()
        .find((row) => row.id === "d1"),
    ).toEqual({
      id: "d1",
      label: "Photos",
      usbVendor: "1058",
      usbProduct: "2621",
      usbSerial: "WX12",
      usbPort: "2-1.3",
      usbModel: "Elements",
      sizeBytes: 4000,
      sleepWhenIdle: false,
      spinDownOnSleep: false,
      lastWokenAt: T1,
      problemCode: null,
      problemMessage: null,
      problemAt: null,
      createdAt: T0,
      updatedAt: T1,
    });
    expect(rows(database, "SELECT id, label FROM disks ORDER BY id")).toEqual(
      before.map((row) => ({ id: row["id"], label: row["label"] })),
    );
    expect(columnNames(database, "disks")).not.toContain("pool_guid");
    expect(getHealth(database.db, "d1")).toEqual({ report: { passed: true }, unavailableReason: null, readAt: T1 });

    const pools = poolOfDisk(database);
    expect(rows(database, "SELECT count(*) AS n FROM pools")).toEqual([{ n: 6 }]);
    expect(pools.get("d1")).toMatchObject({
      name: "tank",
      guid: "111",
      layout: "single",
      size_bytes: 1000,
      allocated_bytes: 400,
      space_at: T1,
      retention_days: 1,
      retention_weeks: 2,
      retention_months: 3,
      retention_years: 4,
      created_at: T0,
      updated_at: T1,
    });
    expect(pools.get("d2")).toMatchObject({
      name: "archive",
      guid: "222",
      layout: "single",
      size_bytes: null,
      allocated_bytes: null,
      space_at: null,
      retention_days: 7,
      retention_weeks: 4,
      retention_months: 6,
      retention_years: 0,
    });
    const ids = [...pools.values()].map((pool) => String(pool["id"]));
    for (const id of ids) expect(id).toMatch(UUID_V4);
    expect(new Set(ids).size).toBe(6);

    expect(rows(database, "SELECT * FROM pool_members WHERE disk_id = 'd1'")).toEqual([
      {
        pool_id: pools.get("d1")?.["id"],
        disk_id: "d1",
        vdev_guid: null,
        partition_uuid: null,
        partition_number: null,
        whole_disk: null,
        missing_since: null,
      },
    ]);
    expect(rows(database, "SELECT count(*) AS n FROM pool_members")).toEqual([{ n: 6 }]);
    expect(rows(database, "SELECT pool_id, pool_name, disk_id, disk_name FROM audit_entries")).toEqual([
      { pool_id: null, pool_name: null, disk_id: "d1", disk_name: "Photos" },
    ]);
    database.sqlite.close();
  });

  it("moves the pool problems to the Pool and keeps every other problem on the Disk", () => {
    const database = seeded();

    migrate(database);

    const pools = poolOfDisk(database);
    const problems = (table: string) =>
      Object.fromEntries(
        rows(database, `SELECT id, problem_code, problem_message, problem_at FROM ${table}`).map((row) => [
          table === "disks" ? row["id"] : [...pools].find(([, pool]) => pool["id"] === row["id"])?.[0],
          row["problem_code"] === null ? null : [row["problem_code"], row["problem_message"], row["problem_at"]],
        ]),
      );
    expect(problems("disks")).toEqual({
      d1: null,
      d2: ["failed", "message failed", T1],
      d3: null,
      d4: null,
      d5: ["not-ready", "message not-ready", T1],
      d6: null,
    });
    expect(problems("pools")).toEqual({
      d1: ["export-failed", "pool is busy", T1],
      d2: null,
      d3: ["pool-in-use-elsewhere", "message pool-in-use-elsewhere", T1],
      d4: ["locked", "message locked", T1],
      d5: null,
      d6: null,
    });
    database.sqlite.close();
  });

  it("moves the dataset policies, the jobs and every run to the disk's Pool, and keeps the run logs", () => {
    const database = seeded();

    migrate(database);

    const pools = poolOfDisk(database);
    const p1 = pools.get("d1")?.["id"];
    const p2 = pools.get("d2")?.["id"];
    expect(rows(database, "SELECT * FROM dataset_retention ORDER BY pool_id = '" + String(p2) + "', dataset_path")).toEqual([
      { pool_id: p1, dataset_path: "backups", days: 0, weeks: 0, months: 12, years: 5, created_at: T0, updated_at: T0 },
      { pool_id: p1, dataset_path: "backups/photos", days: 1, weeks: 0, months: 0, years: 0, created_at: T0, updated_at: T0 },
      { pool_id: p2, dataset_path: "backups", days: 3, weeks: 0, months: 0, years: 0, created_at: T0, updated_at: T0 },
    ]);
    expect(rows(database, "SELECT * FROM sync_jobs ORDER BY id")).toEqual([
      {
        id: "j1",
        name: "Photos",
        share_id: "s1",
        source_subpath: "",
        pool_id: p1,
        destination_path: "backups/photos",
        mirror: 1,
        automatic_snapshots: 1,
        excludes: '["*.tmp"]',
        enabled: 1,
        schedule: '{"kind":"daily","time":"02:00"}',
        schedule_set_at: T0,
        created_at: T0,
        updated_at: T0,
      },
      {
        id: "j2",
        name: "Archive",
        share_id: "s2",
        source_subpath: "docs",
        pool_id: p2,
        destination_path: "backups/archive",
        mirror: 0,
        automatic_snapshots: 1,
        excludes: "[]",
        enabled: 0,
        schedule: null,
        schedule_set_at: null,
        created_at: T0,
        updated_at: T0,
      },
    ]);
    expect(
      rows(
        database,
        "SELECT id, job_id, job_name, pool_id, pool_name, disk_label, status, step, queued_at, started_at, ended_at, scheduled_for, log_seq FROM sync_runs ORDER BY id",
      ),
    ).toEqual([
      {
        id: "r-ended",
        job_id: "j1",
        job_name: "Photos",
        pool_id: p1,
        pool_name: "tank",
        disk_label: "Photos",
        status: "succeeded",
        step: null,
        queued_at: T0,
        started_at: T0,
        ended_at: T1,
        scheduled_for: T0,
        log_seq: 2,
      },
      {
        id: "r-orphan",
        job_id: null,
        job_name: "Deleted job",
        pool_id: p2,
        pool_name: "archive",
        disk_label: "Archive",
        status: "failed",
        step: null,
        queued_at: T0,
        started_at: T0,
        ended_at: T0,
        scheduled_for: null,
        log_seq: 1,
      },
      {
        id: "r-queued",
        job_id: "j2",
        job_name: "Archive",
        pool_id: p2,
        pool_name: "archive",
        disk_label: "Archive",
        status: "queued",
        step: "queued",
        queued_at: T1,
        started_at: null,
        ended_at: null,
        scheduled_for: null,
        log_seq: 0,
      },
      {
        id: "r-running",
        job_id: "j1",
        job_name: "Photos",
        pool_id: p1,
        pool_name: "tank",
        disk_label: "Photos",
        status: "running",
        step: "copying",
        queued_at: T1,
        started_at: T1,
        ended_at: null,
        scheduled_for: null,
        log_seq: 1,
      },
    ]);
    expect(columnNames(database, "sync_runs")).not.toContain("disk_id");
    // Runs queued at the same time keep their order: the queue breaks ties by rowid.
    expect(rows(database, "SELECT id FROM sync_runs ORDER BY rowid").map((row) => row["id"])).toEqual([
      "r-ended",
      "r-running",
      "r-queued",
      "r-orphan",
    ]);
    expect(listRunLog(database.db, "r-ended", { limit: 10, errorsOnly: false }).lines.map((line) => line.text)).toEqual(["start", "a.jpg"]);
    expect(rows(database, "SELECT run_id, seq FROM sync_run_log ORDER BY run_id, seq")).toEqual([
      { run_id: "r-ended", seq: 1 },
      { run_id: "r-ended", seq: 2 },
      { run_id: "r-orphan", seq: 1 },
      { run_id: "r-running", seq: 1 },
    ]);
    // The keys hold after the move: deleting a job still keeps its runs, and a Pool's runs need the Pool.
    database.sqlite.prepare("DELETE FROM sync_jobs WHERE id = 'j2'").run();
    expect(rows(database, "SELECT job_id FROM sync_runs WHERE id = 'r-queued'")).toEqual([{ job_id: null }]);
    expect(() => database.sqlite.prepare("UPDATE sync_runs SET pool_id = 'nope' WHERE id = 'r-ended'").run()).toThrow(/foreign key/i);
    expect(() =>
      database.sqlite
        .prepare(
          "INSERT INTO sync_jobs (id, name, share_id, source_subpath, pool_id, destination_path, excludes, created_at, updated_at) VALUES ('j3', 'photos', 's2', '', ?, 'x', '[]', ?, ?)",
        )
        .run(p1, T0, T0),
    ).toThrow(/unique/i);
    expect(rows(database, "PRAGMA foreign_key_check")).toEqual([]);
    database.sqlite.close();
  });

  it.each([
    ["no pool GUID", { poolName: "tank", poolGuid: null }],
    ["an empty pool GUID", { poolName: "tank", poolGuid: "" }],
    ["no pool name", { poolName: null, poolGuid: "999" }],
  ])("stops on a disk with %s and changes nothing", (_, pool) => {
    const database = seeded();
    insertDisk(database, { id: "bad", label: "Bad", ...pool });
    const before = dump(database);
    const tables = tableNames(database);

    // Drizzle wraps SQLite's error; the guard's message is its cause.
    expect(() => {
      migrate(database);
    }).toThrow(
      expect.objectContaining({ cause: expect.objectContaining({ message: expect.stringMatching(/^Migration 0011 stopped: /) }) }),
    );

    expect(tableNames(database)).toEqual(tables);
    expect(tables).not.toContain("pools");
    expect(columnNames(database, "disks")).toContain("pool_guid");
    expect(dump(database)).toEqual(before);
    expect(rows(database, "SELECT name FROM sqlite_temp_master")).toEqual([]);

    // Once the disk is fixed, the migration runs.
    database.sqlite.prepare("UPDATE disks SET pool_name = 'fixed', pool_guid = '999' WHERE id = 'bad'").run();
    migrate(database);
    expect(poolOfDisk(database).get("bad")).toMatchObject({ name: "fixed", guid: "999" });
    database.sqlite.close();
  });

  it("changes nothing when run a second time", () => {
    const database = seeded();
    migrate(database);
    const after = dump(database);

    migrate(database);

    expect(dump(database)).toEqual(after);
    database.sqlite.close();
  });
});

describe("migration 0012: partition number", () => {
  it("adds an empty partition number to each stored member", () => {
    const database = migratedBefore("0012");
    const at = "2026-01-01T00:00:00.000Z";
    database.sqlite
      .prepare(
        `INSERT INTO disks (id, label, usb_vendor, usb_product, usb_serial, usb_port, created_at, updated_at)
         VALUES ('d1', 'Photos', '1058', '2621', 'WX12', '2-1', '${at}', '${at}')`,
      )
      .run();
    database.sqlite
      .prepare(
        `INSERT INTO pools (id, name, guid, layout, created_at, updated_at) VALUES ('p1', 'tank', '111', 'single', '${at}', '${at}')`,
      )
      .run();
    database.sqlite
      .prepare(`INSERT INTO pool_members (pool_id, disk_id, vdev_guid, partition_uuid, whole_disk) VALUES ('p1', 'd1', 'v1', 'part-1', 0)`)
      .run();

    migrate(database);

    expect(database.sqlite.prepare("SELECT vdev_guid, partition_uuid, partition_number FROM pool_members").all()).toEqual([
      { vdev_guid: "v1", partition_uuid: "part-1", partition_number: null },
    ]);
    database.sqlite.close();
  });
});

describe("migration 0013: runs outlive their pool", () => {
  it("keeps every run and its log, and lets a run's Pool go", () => {
    const database = migratedBefore("0013");
    const at = "2026-01-01T00:00:00.000Z";
    database.sqlite
      .prepare(
        `INSERT INTO pools (id, name, guid, layout, created_at, updated_at) VALUES ('p1', 'tank', '111', 'single', '${at}', '${at}')`,
      )
      .run();
    database.sqlite
      .prepare(
        `INSERT INTO sync_runs (id, job_name, pool_id, pool_name, disk_label, trigger, status, queued_at, ended_at)
         VALUES ('r1', 'Photos', 'p1', 'tank', 'Photos disk', 'manual', 'succeeded', '${at}', '${at}')`,
      )
      .run();
    database.sqlite.prepare(`INSERT INTO sync_run_log (run_id, seq, at, kind, text) VALUES ('r1', 1, '${at}', 'info', 'started')`).run();

    migrate(database);

    expect(database.sqlite.prepare("SELECT id, pool_id, pool_name, disk_label, status FROM sync_runs").all()).toEqual([
      { id: "r1", pool_id: "p1", pool_name: "tank", disk_label: "Photos disk", status: "succeeded" },
    ]);
    expect(database.sqlite.prepare("SELECT run_id, seq FROM sync_run_log").all()).toEqual([{ run_id: "r1", seq: 1 }]);

    database.sqlite.prepare("DELETE FROM pools WHERE id = 'p1'").run();
    expect(database.sqlite.prepare("SELECT id, pool_id, pool_name FROM sync_runs").all()).toEqual([
      { id: "r1", pool_id: null, pool_name: "tank" },
    ]);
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
