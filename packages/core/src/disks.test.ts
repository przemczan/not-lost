import { beforeEach, describe, expect, it } from "vitest";
import {
  clearProblem,
  disks,
  getDisk,
  getHealth,
  getRetention,
  IN_MEMORY,
  insertDisk,
  listDatasetRetention,
  listDisks,
  migrate,
  openDatabase,
  recordHealth,
  recordSpace,
  recordWake,
  saveDatasetRetention,
  saveRetention,
  setDiskPort,
  setProblem,
  updateDiskSettings,
  type Database,
  type NewDisk,
} from "./index.ts";

const NOW = "2026-01-01T00:00:00.000Z";

function disk(overrides: Partial<NewDisk> = {}): NewDisk {
  return {
    id: "d1",
    label: "Photos",
    usbVendor: "0781",
    usbProduct: "5583",
    usbSerial: "S1",
    usbPort: "2-1",
    usbModel: "Ultra",
    sizeBytes: 1000,
    poolName: "tank",
    poolGuid: "111",
    ...overrides,
  };
}

let database: Database;

beforeEach(() => {
  database = openDatabase(IN_MEMORY);
  migrate(database);
});

describe("disk queries", () => {
  it("inserts a disk with sleep and spin-down on and nothing else known", () => {
    const row = insertDisk(database.db, disk(), NOW);

    expect(row).toMatchObject({
      id: "d1",
      sleepWhenIdle: true,
      spinDownOnSleep: true,
      lastWokenAt: null,
      problemCode: null,
      spaceAt: null,
      createdAt: NOW,
    });
    expect(getDisk(database.db, "d1")).toEqual(row);
    expect(getDisk(database.db, "nope")).toBeUndefined();
  });

  it("lists disks by label without regard to case", () => {
    insertDisk(database.db, disk({ id: "b", label: "beta", poolGuid: "2", usbSerial: "B" }), NOW);
    insertDisk(database.db, disk({ id: "a", label: "Alpha", poolGuid: "1", usbSerial: "A" }), NOW);

    expect(listDisks(database.db).map((row) => row.id)).toEqual(["a", "b"]);
  });

  it("updates the settings and the port", () => {
    insertDisk(database.db, disk(), NOW);

    const row = updateDiskSettings(
      database.db,
      "d1",
      { label: "Archive", sleepWhenIdle: false, spinDownOnSleep: false },
      "2026-01-02T00:00:00.000Z",
    );
    setDiskPort(database.db, "d1", "2-1.3", NOW);

    expect(row).toMatchObject({ label: "Archive", sleepWhenIdle: false, spinDownOnSleep: false, updatedAt: "2026-01-02T00:00:00.000Z" });
    expect(getDisk(database.db, "d1")?.usbPort).toBe("2-1.3");
    expect(updateDiskSettings(database.db, "nope", { label: "x" }, NOW)).toBeUndefined();
  });

  it("records a wake, a problem, and the space, and clears the problem", () => {
    insertDisk(database.db, disk(), NOW);

    recordWake(database.db, "d1", { at: NOW, usbPort: "2-2", poolName: "tank2" });
    setProblem(database.db, "d1", { code: "not-ready", message: "disk not ready", at: NOW });
    recordSpace(database.db, "d1", { sizeBytes: 100, allocatedBytes: 40, at: NOW });
    expect(getDisk(database.db, "d1")).toMatchObject({
      lastWokenAt: NOW,
      usbPort: "2-2",
      poolName: "tank2",
      problemCode: "not-ready",
      problemMessage: "disk not ready",
      problemAt: NOW,
      poolSizeBytes: 100,
      poolAllocatedBytes: 40,
      spaceAt: NOW,
    });

    clearProblem(database.db, "d1");
    expect(getDisk(database.db, "d1")).toMatchObject({ problemCode: null, problemMessage: null, problemAt: null });
  });
});

describe("disk retention", () => {
  it("keeps 7 days, 4 weeks, 6 months and 0 years on a new disk, and has none for an unknown one", () => {
    insertDisk(database.db, disk(), NOW);

    expect(getRetention(database.db, "d1")).toEqual({ days: 7, weeks: 4, months: 6, years: 0 });
    expect(getRetention(database.db, "nope")).toBeNull();
  });

  it("saves a policy for one disk only", () => {
    insertDisk(database.db, disk(), NOW);
    insertDisk(database.db, disk({ id: "d2", label: "Other", usbSerial: "S2", poolGuid: "222" }), NOW);

    saveRetention(database.db, "d1", { days: 0, weeks: 12, months: 999, years: 3 });
    expect(getRetention(database.db, "d1")).toEqual({ days: 0, weeks: 12, months: 999, years: 3 });
    expect(getRetention(database.db, "d2")).toEqual({ days: 7, weeks: 4, months: 6, years: 0 });
  });
});

describe("dataset retention", () => {
  const yearly = { days: 0, weeks: 0, months: 12, years: 5 };

  it("saves, replaces and removes a dataset's own policy, per disk", () => {
    insertDisk(database.db, disk(), NOW);
    insertDisk(database.db, disk({ id: "d2", label: "Other", usbSerial: "S2", poolGuid: "222" }), NOW);

    saveDatasetRetention(database.db, "d1", "backups", { days: 7, weeks: 0, months: 0, years: 0 }, NOW);
    saveDatasetRetention(database.db, "d1", "backups", yearly, NOW);
    saveDatasetRetention(database.db, "d1", "backups/photos", { days: 1, weeks: 0, months: 0, years: 0 }, NOW);
    expect(listDatasetRetention(database.db, "d1")).toEqual([
      { datasetPath: "backups", policy: yearly },
      { datasetPath: "backups/photos", policy: { days: 1, weeks: 0, months: 0, years: 0 } },
    ]);
    expect(listDatasetRetention(database.db, "d2")).toEqual([]);

    saveDatasetRetention(database.db, "d1", "backups/photos", null, NOW);
    expect(listDatasetRetention(database.db, "d1")).toEqual([{ datasetPath: "backups", policy: yearly }]);
  });

  it("is deleted with its disk", () => {
    insertDisk(database.db, disk(), NOW);
    saveDatasetRetention(database.db, "d1", "backups", yearly, NOW);

    database.db.delete(disks).run();
    expect(listDatasetRetention(database.db, "d1")).toEqual([]);
  });
});

describe("disk health", () => {
  const report = { protocol: "ata", passed: true, reallocatedSectors: 0 };

  it("has none until the disk is first read", () => {
    insertDisk(database.db, disk(), NOW);

    expect(getHealth(database.db, "d1")).toBeNull();
  });

  it("saves the last read per disk, replacing the one before", () => {
    insertDisk(database.db, disk(), NOW);
    insertDisk(database.db, disk({ id: "d2", label: "Other", usbSerial: "S2", poolGuid: "222" }), NOW);

    recordHealth(database.db, "d1", { report, unavailableReason: null, readAt: NOW });
    expect(getHealth(database.db, "d1")).toEqual({ report, unavailableReason: null, readAt: NOW });

    const later = "2026-01-02T00:00:00.000Z";
    recordHealth(database.db, "d1", { report: null, unavailableReason: "The disk gave no SMART data.", readAt: later });
    recordHealth(database.db, "d2", { report, unavailableReason: null, readAt: NOW });
    expect(getHealth(database.db, "d1")).toEqual({ report: null, unavailableReason: "The disk gave no SMART data.", readAt: later });
    expect(getHealth(database.db, "d2")).toEqual({ report, unavailableReason: null, readAt: NOW });
  });

  it("is deleted with its disk", () => {
    insertDisk(database.db, disk(), NOW);
    recordHealth(database.db, "d1", { report, unavailableReason: null, readAt: NOW });

    database.db.delete(disks).run();
    expect(getHealth(database.db, "d1")).toBeNull();
  });
});

describe("disk uniqueness", () => {
  beforeEach(() => {
    insertDisk(database.db, disk(), NOW);
  });

  it("refuses a second disk with the same pool GUID", () => {
    expect(() => insertDisk(database.db, disk({ id: "d2", label: "Other", usbSerial: "S2" }), NOW)).toThrow(/unique/i);
  });

  it("refuses the same fingerprint, but allows several disks without a serial", () => {
    expect(() => insertDisk(database.db, disk({ id: "d2", label: "Other", poolGuid: "222" }), NOW)).toThrow(/unique/i);

    insertDisk(database.db, disk({ id: "d3", label: "No serial 1", usbSerial: "", poolGuid: "333" }), NOW);
    expect(() => insertDisk(database.db, disk({ id: "d4", label: "No serial 2", usbSerial: "", poolGuid: "444" }), NOW)).not.toThrow();
  });

  it("refuses a label that differs only in case", () => {
    expect(() => insertDisk(database.db, disk({ id: "d2", label: "PHOTOS", usbSerial: "S2", poolGuid: "222" }), NOW)).toThrow(/unique/i);
  });
});
