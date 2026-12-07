import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { insertDisk, listDisks, openDatabase } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backUpScheduled, backupsFolder } from "./backups.ts";
import { migrateWithBackup } from "./migrations.ts";
import { checkRestore, PRE_RESTORE_NAME, restoreBackup } from "./restore.ts";

let folder: string;
const databaseFile = (): string => join(folder, "notlost.db");
const backups = (): string => backupsFolder(databaseFile());
const NOW = new Date("2026-12-07T12:00:00Z");

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "notlost-restore-"));
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function addDisks(path: string, ...labels: string[]): void {
  const database = openDatabase(path);
  try {
    migrateWithBackup(database, path, () => NOW);
    for (const label of labels) {
      const disk = { id: label, label, usbVendor: "0781", usbProduct: "5583", usbSerial: label, usbPort: "2-1" };
      insertDisk(database.db, { ...disk, usbModel: null, sizeBytes: null, poolName: label, poolGuid: label }, NOW.toISOString());
    }
  } finally {
    database.sqlite.close();
  }
}

/** The disk labels in a database file, read as the service would. */
function diskLabels(path: string): string[] {
  const database = openDatabase(path, { readonly: true });
  try {
    return listDisks(database.db).map((disk) => disk.label);
  } finally {
    database.sqlite.close();
  }
}

/** A scheduled backup of the database as it is now, by name. */
function backUp(at: Date): string {
  const database = openDatabase(databaseFile(), { readonly: true });
  try {
    const path = backUpScheduled(database.sqlite, databaseFile(), at);
    return path.slice(backups().length + 1);
  } finally {
    database.sqlite.close();
  }
}

/** Overwrites the middle of the file with garbage, as a failing disk might. */
function corrupt(path: string): void {
  const size = statSync(path).size;
  const fd = openSync(path, "r+");
  try {
    writeSync(fd, Buffer.alloc(4096, 0xa5), 0, 4096, Math.floor(size / 2 / 4096) * 4096);
  } finally {
    closeSync(fd);
  }
}

/** Records a migration this release doesn't ship, as a newer release would. */
function markNewer(path: string): void {
  const database = openDatabase(path);
  try {
    database.sqlite.prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('future', ?)").run(Date.UTC(2100, 0, 1));
    database.sqlite.pragma("journal_mode = DELETE");
  } finally {
    database.sqlite.close();
  }
}

describe("restore --check", () => {
  it("passes a sound backup and changes nothing", () => {
    addDisks(databaseFile(), "First");
    const name = backUp(NOW);
    const before = readdirSync(backups());
    expect(() => {
      checkRestore(databaseFile(), name);
    }).not.toThrow();
    expect(readdirSync(backups())).toEqual(before);
  });

  it("refuses a damaged copy", () => {
    addDisks(databaseFile(), ...Array.from({ length: 100 }, (_, index) => `Disk ${index}`));
    const name = backUp(NOW);
    corrupt(join(backups(), name));
    expect(() => {
      checkRestore(databaseFile(), name);
    }).toThrow(/is damaged/);
  });

  it("refuses a file that is not a database at all", () => {
    addDisks(databaseFile(), "First");
    mkdirSync(backups(), { recursive: true });
    writeFileSync(join(backups(), "notes.txt"), "not a database, but long enough to have a header of sorts.".repeat(10));
    expect(() => {
      checkRestore(databaseFile(), "notes.txt");
    }).toThrow(/notes\.txt/);
  });

  it("refuses a backup a newer release wrote", () => {
    addDisks(databaseFile(), "First");
    const name = backUp(NOW);
    markNewer(join(backups(), name));
    expect(() => {
      checkRestore(databaseFile(), name);
    }).toThrow(/newer version of NotLost/);
  });

  it("refuses a name outside backups/", () => {
    addDisks(databaseFile(), "First");
    backUp(NOW);
    mkdirSync(join(backups(), "folder"));
    const refused: [string, RegExp][] = [
      ["../notlost.db", /is not a backup name/],
      ["/etc/passwd", /is not a backup name/],
      ["folder/x.sqlite", /is not a backup name/],
      ["..", /is not a backup name/],
      ["", /is not a backup name/],
      ["missing.sqlite", /There is no backup named/],
      ["folder", /is not a regular file/],
    ];
    for (const [name, message] of refused) {
      expect(() => {
        checkRestore(databaseFile(), name);
      }, name).toThrow(message);
    }
  });
});

describe("restore", () => {
  it("swaps the backup in, saves the current database first and removes the old WAL files", () => {
    addDisks(databaseFile(), "First");
    const name = backUp(NOW);
    addDisks(databaseFile(), "Second");
    writeFileSync(join(backups(), PRE_RESTORE_NAME), "an older pre-restore copy");
    writeFileSync(`${databaseFile()}-wal`, "");
    writeFileSync(`${databaseFile()}-shm`, "");

    restoreBackup(databaseFile(), name, NOW);

    expect(existsSync(`${databaseFile()}-wal`)).toBe(false);
    expect(existsSync(`${databaseFile()}-shm`)).toBe(false);
    expect(diskLabels(databaseFile())).toEqual(["First"]);
    expect(diskLabels(join(backups(), PRE_RESTORE_NAME))).toEqual(["First", "Second"]);
    expect(readdirSync(folder).filter((file) => file.startsWith("."))).toEqual([]);
    expect(readdirSync(backups()).filter((file) => file.startsWith("pre-restore"))).toEqual([PRE_RESTORE_NAME]);
  });

  it("undoes itself by restoring pre-restore.sqlite", () => {
    addDisks(databaseFile(), "First");
    const name = backUp(NOW);
    addDisks(databaseFile(), "Second");
    restoreBackup(databaseFile(), name, NOW);
    restoreBackup(databaseFile(), PRE_RESTORE_NAME, new Date(NOW.getTime() + 1000));
    expect(diskLabels(databaseFile())).toEqual(["First", "Second"]);
    expect(diskLabels(join(backups(), PRE_RESTORE_NAME))).toEqual(["First"]);
  });

  it("restores when there is no database yet", () => {
    addDisks(databaseFile(), "First");
    const name = backUp(NOW);
    rmSync(databaseFile());
    restoreBackup(databaseFile(), name, NOW);
    expect(diskLabels(databaseFile())).toEqual(["First"]);
    expect(existsSync(join(backups(), PRE_RESTORE_NAME))).toBe(false);
  });

  it("leaves everything as it was when the backup fails its checks", () => {
    addDisks(databaseFile(), "First");
    const name = backUp(NOW);
    addDisks(databaseFile(), "Second");
    markNewer(join(backups(), name));
    expect(() => {
      restoreBackup(databaseFile(), name, NOW);
    }).toThrow(/newer version/);
    expect(diskLabels(databaseFile())).toEqual(["First", "Second"]);
    expect(existsSync(join(backups(), PRE_RESTORE_NAME))).toBe(false);
  });
});
