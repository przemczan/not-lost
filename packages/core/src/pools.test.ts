import { beforeEach, describe, expect, it } from "vitest";
import {
  addDisk,
  addPoolMember,
  clearMembersMissing,
  clearPoolProblem,
  deleteDatasetRetention,
  disks,
  fillPoolMember,
  getDisk,
  getHealth,
  getPool,
  getPoolByGuid,
  getPoolRetention,
  getSyncRun,
  IN_MEMORY,
  insertPool,
  insertSyncRun,
  linkPoolMember,
  listAllPoolMembers,
  listDatasetRetention,
  listPoolMembers,
  listPools,
  listPoolsOnDisk,
  markMemberLost,
  markMemberMissing,
  migrate,
  moveDatasetRetention,
  openDatabase,
  poolDiskLabels,
  pools,
  recordPoolName,
  recordHealth,
  recordPoolSpace,
  insertSyncJob,
  planDiskRemoval,
  removeDisk,
  removePool,
  removePoolMember,
  saveDatasetRetention,
  savePoolRetention,
  setPoolLayout,
  setPoolProblem,
  type Database,
  type NewDisk,
  type NewPool,
  type NewPoolMember,
} from "./index.ts";

const NOW = "2026-01-01T00:00:00.000Z";
const LATER = "2026-01-02T00:00:00.000Z";

function disk(id: string, label: string): NewDisk {
  return { id, label, usbVendor: "0781", usbProduct: "5583", usbSerial: id, usbPort: "2-1", usbModel: "Ultra", sizeBytes: 1000 };
}

function pool(id: string, name: string, overrides: Partial<NewPool> = {}): NewPool {
  return { id, name, guid: `guid-${id}`, layout: "single", ...overrides };
}

function member(diskId: string | null, vdevGuid: string | null, overrides: Partial<NewPoolMember> = {}): NewPoolMember {
  return { diskId, vdevGuid, partitionUuid: null, partitionNumber: null, wholeDisk: true, ...overrides };
}

/** A member's facts for the Partition with this number. */
function partition(number: number): Partial<NewPoolMember> {
  return { partitionUuid: `part-${number}`, partitionNumber: number, wholeDisk: false };
}

let database: Database;

beforeEach(() => {
  database = openDatabase(IN_MEMORY);
  migrate(database);
});

/** Disk d1 with Pool p1 (tank), and Disk d2 with Pools p2 (zeta) and p3 (alpha) on two Partitions. */
function addTwoDisks(): void {
  addDisk(database.db, { disk: disk("d1", "Photos"), pools: [{ pool: pool("p1", "tank"), members: [member("d1", "v1")] }] }, NOW);
  addDisk(
    database.db,
    {
      disk: disk("d2", "Archive"),
      pools: [
        { pool: pool("p2", "zeta"), members: [member("d2", "v2", { partitionUuid: "part-2", wholeDisk: false })] },
        { pool: pool("p3", "alpha"), members: [member("d2", "v3", { partitionUuid: "part-3", wholeDisk: false })] },
      ],
    },
    NOW,
  );
}

describe("addDisk", () => {
  it("saves the Disk and its Pools with their members, the space and problem empty and the default policy", () => {
    const saved = addDisk(
      database.db,
      { disk: disk("d1", "Photos"), pools: [{ pool: pool("p1", "tank"), members: [member("d1", "v1")] }] },
      NOW,
    );

    expect(saved.disk).toMatchObject({ id: "d1", label: "Photos", createdAt: NOW });
    expect(saved.pools).toEqual([
      {
        id: "p1",
        name: "tank",
        guid: "guid-p1",
        layout: "single",
        sizeBytes: null,
        allocatedBytes: null,
        spaceAt: null,
        retentionDays: 7,
        retentionWeeks: 4,
        retentionMonths: 6,
        retentionYears: 0,
        problemCode: null,
        problemMessage: null,
        problemAt: null,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);
    expect(getPool(database.db, "p1")).toEqual(saved.pools[0]);
    expect(getPool(database.db, "nope")).toBeUndefined();
    expect(getPoolByGuid(database.db, "guid-p1")).toEqual(saved.pools[0]);
    expect(getPoolByGuid(database.db, "guid-nope")).toBeUndefined();
    expect(listPoolMembers(database.db, "p1")).toEqual([
      { poolId: "p1", diskId: "d1", vdevGuid: "v1", partitionUuid: null, partitionNumber: null, wholeDisk: true, missingSince: null },
    ]);
  });

  it("saves a Disk with no Pool", () => {
    addDisk(database.db, { disk: disk("d1", "Photos"), pools: [] }, NOW);

    expect(getDisk(database.db, "d1")).toBeDefined();
    expect(listPools(database.db)).toEqual([]);
  });

  it("saves several Pools on one Disk, each with its member and partition number", () => {
    const saved = addDisk(
      database.db,
      {
        disk: disk("d1", "Photos"),
        pools: [
          { pool: pool("p1", "tank"), members: [member("d1", "v1", partition(2))] },
          { pool: pool("p2", "vault"), members: [member("d1", "v2", partition(3))] },
        ],
      },
      NOW,
    );

    expect(saved.pools.map((row) => row.id)).toEqual(["p1", "p2"]);
    expect(listPoolsOnDisk(database.db, "d1").map((row) => row.id)).toEqual(["p1", "p2"]);
    expect(listAllPoolMembers(database.db)).toMatchObject([
      { poolId: "p1", diskId: "d1", vdevGuid: "v1", partitionNumber: 2 },
      { poolId: "p2", diskId: "d1", vdevGuid: "v2", partitionNumber: 3 },
    ]);
  });

  it("saves none of the Pools when one of them is refused", () => {
    addDisk(database.db, { disk: disk("d1", "Photos"), pools: [{ pool: pool("p1", "tank"), members: [member("d1", "v1")] }] }, NOW);

    expect(() =>
      addDisk(
        database.db,
        {
          disk: disk("d2", "Archive"),
          pools: [
            { pool: pool("p2", "vault"), members: [member("d2", "v2")] },
            { pool: pool("p3", "tank2", { guid: "guid-p1" }), members: [member("d2", "v3")] },
          ],
        },
        NOW,
      ),
    ).toThrow(/unique/i);
    expect(getDisk(database.db, "d2")).toBeUndefined();
    expect(listPools(database.db).map((row) => row.id)).toEqual(["p1"]);
  });

  it("saves nothing when a Pool is refused: a second Pool with the same GUID", () => {
    addDisk(database.db, { disk: disk("d1", "Photos"), pools: [{ pool: pool("p1", "tank"), members: [member("d1", "v1")] }] }, NOW);

    expect(() =>
      addDisk(
        database.db,
        { disk: disk("d2", "Archive"), pools: [{ pool: pool("p2", "tank2", { guid: "guid-p1" }), members: [member("d2", "v2")] }] },
        NOW,
      ),
    ).toThrow(/unique/i);
    expect(getDisk(database.db, "d2")).toBeUndefined();
    expect(listPools(database.db).map((row) => row.id)).toEqual(["p1"]);
  });

  it("refuses two members of one Pool with the same vdev GUID or the same Disk", () => {
    addDisk(database.db, { disk: disk("d1", "Photos"), pools: [] }, NOW);
    addDisk(database.db, { disk: disk("d2", "Archive"), pools: [] }, NOW);

    expect(() =>
      addDisk(
        database.db,
        {
          disk: disk("d3", "Third"),
          pools: [{ pool: pool("p1", "m", { layout: "mirror" }), members: [member("d1", "v"), member("d2", "v")] }],
        },
        NOW,
      ),
    ).toThrow(/unique/i);
    expect(() =>
      addDisk(
        database.db,
        {
          disk: disk("d3", "Third"),
          pools: [{ pool: pool("p1", "m", { layout: "mirror" }), members: [member("d1", "v1"), member("d1", "v2")] }],
        },
        NOW,
      ),
    ).toThrow(/unique/i);
    expect(getDisk(database.db, "d3")).toBeUndefined();
  });

  describe("a Mirror's side on no Disk", () => {
    const incomplete = { code: "pool-incomplete", message: "Add its other disk.", at: NOW };
    const onPartition2 = { partitionUuid: "part-2", partitionNumber: 2, wholeDisk: false };

    beforeEach(() => {
      addDisk(
        database.db,
        {
          disk: disk("d1", "Photos"),
          pools: [
            { pool: pool("m", "mirror", { layout: "mirror" }), members: [member("d1", "v1"), member(null, "v2")], problem: incomplete },
          ],
        },
        NOW,
      );
    });

    it("saves a new Pool with its problem", () => {
      expect(getPool(database.db, "m")).toMatchObject({ problemCode: "pool-incomplete", problemMessage: "Add its other disk." });
    });

    it("links it to the Disk that holds it, with its device facts, and clears pool-incomplete", () => {
      addDisk(
        database.db,
        { disk: disk("d2", "Archive"), pools: [], links: [{ poolId: "m", vdevGuid: "v2", device: onPartition2 }] },
        LATER,
      );

      expect(listPoolMembers(database.db, "m")).toEqual(
        expect.arrayContaining([expect.objectContaining({ diskId: "d2", vdevGuid: "v2", partitionUuid: "part-2", partitionNumber: 2 })]),
      );
      expect(getPool(database.db, "m")).toMatchObject({ problemCode: null, problemMessage: null });
    });

    it("saves nothing when the side to link is on a Disk already", () => {
      const link = { poolId: "m", vdevGuid: "v1", device: onPartition2 };

      expect(() => addDisk(database.db, { disk: disk("d2", "Archive"), pools: [], links: [link] }, LATER)).toThrow(/no member v1/);
      expect(getDisk(database.db, "d2")).toBeUndefined();
      expect(getPool(database.db, "m")?.problemCode).toBe("pool-incomplete");
    });
  });
});

describe("pool queries", () => {
  it("lists every Pool and the Pools on one Disk, by name", () => {
    addTwoDisks();

    expect(listPools(database.db).map((row) => row.id)).toEqual(["p3", "p1", "p2"]);
    expect(listPoolsOnDisk(database.db, "d2").map((row) => row.id)).toEqual(["p3", "p2"]);
    expect(listPoolsOnDisk(database.db, "d1").map((row) => row.id)).toEqual(["p1"]);
    expect(listPoolsOnDisk(database.db, "nope")).toEqual([]);
  });

  it("lists a Pool's members, those on an added Disk first, and every member", () => {
    addDisk(database.db, { disk: disk("d1", "Photos"), pools: [] }, NOW);
    addDisk(database.db, { disk: disk("d2", "Archive"), pools: [] }, NOW);
    addDisk(
      database.db,
      {
        disk: disk("d3", "Third"),
        pools: [
          { pool: pool("pm", "mirror", { layout: "mirror" }), members: [member(null, "vx"), member("d3", "v3"), member("d1", "v1")] },
        ],
      },
      NOW,
    );

    expect(listPoolMembers(database.db, "pm").map((row) => row.diskId)).toEqual(["d1", "d3", null]);
    expect(listAllPoolMembers(database.db)).toHaveLength(3);
    expect(listPoolsOnDisk(database.db, "d1").map((row) => row.id)).toEqual(["pm"]);
    expect(listPoolsOnDisk(database.db, "d2")).toEqual([]);
  });

  it("joins the labels of a Pool's added Disks, by label", () => {
    addDisk(database.db, { disk: disk("d1", "photos"), pools: [] }, NOW);
    addDisk(
      database.db,
      {
        disk: disk("d2", "Archive"),
        pools: [
          { pool: pool("pm", "mirror", { layout: "mirror" }), members: [member("d1", "v1"), member("d2", "v2"), member(null, "v3")] },
          { pool: pool("p2", "solo"), members: [member("d2", "v4")] },
        ],
      },
      NOW,
    );

    expect(poolDiskLabels(database.db, "pm")).toBe("Archive, photos");
    expect(poolDiskLabels(database.db, "p2")).toBe("Archive");
    expect(poolDiskLabels(database.db, "nope")).toBe("");
  });

  it("records the name the Pool was imported under", () => {
    addTwoDisks();

    recordPoolName(database.db, "p1", "tank-renamed", LATER);
    expect(getPool(database.db, "p1")).toMatchObject({ name: "tank-renamed", guid: "guid-p1", updatedAt: LATER });
  });

  it("deletes a Disk's members with the Disk and a Pool's members with the Pool", () => {
    addTwoDisks();

    database.db.delete(disks).run();
    expect(listAllPoolMembers(database.db)).toEqual([]);
    expect(listPools(database.db)).toHaveLength(3);

    addDisk(database.db, { disk: disk("d1", "Photos"), pools: [{ pool: pool("p9", "nine"), members: [member("d1", "v9")] }] }, NOW);
    database.db.delete(pools).run();
    expect(listAllPoolMembers(database.db)).toEqual([]);
  });
});

function addRun(id: string, poolId: string): void {
  insertSyncRun(database.db, {
    id,
    jobId: null,
    jobName: "Photos",
    poolId,
    poolName: "tank",
    diskLabel: "Photos",
    trigger: "manual",
    status: "succeeded",
    queuedAt: NOW,
    endedAt: NOW,
  });
}

describe("removePool", () => {
  const report = { kind: "ata" };

  it("deletes a Single Pool and the Disk it was alone on, with its Health and retention", () => {
    addTwoDisks();
    recordHealth(database.db, "d1", { report, unavailableReason: null, readAt: NOW });
    saveDatasetRetention(database.db, "p1", "backups", { days: 1, weeks: 0, months: 0, years: 1 }, NOW);

    expect(removePool(database.db, "p1")).toEqual({ removedDiskIds: ["d1"] });

    expect(getPool(database.db, "p1")).toBeUndefined();
    expect(getDisk(database.db, "d1")).toBeUndefined();
    expect(getHealth(database.db, "d1")).toBeNull();
    expect(listDatasetRetention(database.db, "p1")).toEqual([]);
    expect(listAllPoolMembers(database.db).map((row) => row.poolId)).toEqual(["p2", "p3"]);
  });

  it("keeps a Disk that holds another Pool", () => {
    addTwoDisks();

    expect(removePool(database.db, "p2")).toEqual({ removedDiskIds: [] });

    expect(getDisk(database.db, "d2")).toBeDefined();
    expect(listPoolsOnDisk(database.db, "d2").map((row) => row.id)).toEqual(["p3"]);
  });

  it("forgets one Disk of a Mirror and keeps the other that holds another Pool", () => {
    addTwoDisks();
    insertPool(database.db, pool("pm", "mirror", { layout: "mirror" }), [member("d1", "va"), member("d2", "vb", partition(4))], NOW);
    removePool(database.db, "p1");

    expect(removePool(database.db, "pm")).toEqual({ removedDiskIds: ["d1"] });

    expect(getDisk(database.db, "d1")).toBeUndefined();
    expect(getDisk(database.db, "d2")).toBeDefined();
  });

  it("forgets both Disks of a Mirror alone on them, and one whose member is on no Disk", () => {
    addDisk(database.db, { disk: disk("d1", "Photos"), pools: [] }, NOW);
    addDisk(database.db, { disk: disk("d2", "Archive"), pools: [] }, NOW);
    insertPool(database.db, pool("pm", "mirror", { layout: "mirror" }), [member("d1", "va"), member("d2", "vb")], NOW);
    insertPool(database.db, pool("pn", "half", { layout: "mirror" }), [member(null, "vc")], NOW);

    expect(removePool(database.db, "pm")).toEqual({ removedDiskIds: ["d1", "d2"] });
    expect(removePool(database.db, "pn")).toEqual({ removedDiskIds: [] });
    expect(listPools(database.db)).toEqual([]);
  });

  it("keeps the Pool's runs with their names and no Pool", () => {
    addTwoDisks();
    addRun("r1", "p1");
    addRun("r2", "p2");

    removePool(database.db, "p1");

    expect(getSyncRun(database.db, "r1")).toMatchObject({ poolId: null, poolName: "tank", diskLabel: "Photos" });
    expect(getSyncRun(database.db, "r2")).toMatchObject({ poolId: "p2" });
  });
});

/** Disk d1 with Single p1 (tank), Disk d2 with Single p2 (zeta), and Mirror pm (mirror) across both. */
function addMirrorAcrossTwoDisks(): void {
  addDisk(
    database.db,
    { disk: disk("d1", "Photos"), pools: [{ pool: pool("p1", "tank"), members: [member("d1", "v1", partition(1))] }] },
    NOW,
  );
  addDisk(
    database.db,
    { disk: disk("d2", "Archive"), pools: [{ pool: pool("p2", "zeta"), members: [member("d2", "v2", partition(1))] }] },
    NOW,
  );
  insertPool(
    database.db,
    pool("pm", "mirror", { layout: "mirror" }),
    [member("d1", "va", partition(2)), member("d2", "vb", partition(2))],
    NOW,
  );
}

function addJob(id: string, poolId: string): void {
  insertSyncJob(database.db, {
    share: { id: `s-${id}`, address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: NOW, updatedAt: NOW },
    job: { id, name: id, shareId: `s-${id}`, sourceSubpath: "", poolId, destinationPath: id, excludes: [], createdAt: NOW, updatedAt: NOW },
  });
}

describe("removeDisk", () => {
  it("deletes a Single Pool only on the Disk with its retention, keeps its runs with no Pool, and deletes the Disk and its Health", () => {
    addTwoDisks();
    recordHealth(database.db, "d1", { report: { kind: "ata" }, unavailableReason: null, readAt: NOW });
    saveDatasetRetention(database.db, "p1", "backups", { days: 1, weeks: 0, months: 0, years: 1 }, NOW);
    addRun("r1", "p1");

    expect(removeDisk(database.db, "d1", LATER)).toEqual({ poolsRemoved: ["p1"], poolsKept: [] });

    expect(getPool(database.db, "p1")).toBeUndefined();
    expect(listDatasetRetention(database.db, "p1")).toEqual([]);
    expect(getSyncRun(database.db, "r1")).toMatchObject({ poolId: null, poolName: "tank", diskLabel: "Photos" });
    expect(getDisk(database.db, "d1")).toBeUndefined();
    expect(getHealth(database.db, "d1")).toBeNull();
    expect(listPools(database.db).map((row) => row.id)).toEqual(["p3", "p2"]);
  });

  it("keeps a Mirror whose other side is on another added Disk, its side on no Disk and missing since now", () => {
    addMirrorAcrossTwoDisks();
    savePoolRetention(database.db, "pm", { days: 2, weeks: 0, months: 0, years: 0 });
    addJob("j1", "pm");

    expect(planDiskRemoval(database.db, "d1")).toMatchObject({
      poolsRemoved: [{ id: "p1" }],
      poolsKept: [{ pool: { id: "pm" }, sides: [{ vdevGuid: "va" }], otherSides: [{ vdevGuid: "vb" }] }],
    });
    expect(removeDisk(database.db, "d1", LATER)).toEqual({ poolsRemoved: ["p1"], poolsKept: ["pm"] });

    expect(getPoolRetention(database.db, "pm")).toEqual({ days: 2, weeks: 0, months: 0, years: 0 });
    expect(listPoolMembers(database.db, "pm")).toMatchObject([
      { diskId: "d2", vdevGuid: "vb", missingSince: null },
      { diskId: null, vdevGuid: "va", partitionUuid: "part-2", missingSince: LATER },
    ]);
    // Adding the disk back, as a new Disk, links the side again by its vdev GUID.
    addDisk(database.db, { disk: disk("d3", "Photos"), pools: [] }, LATER);
    expect(linkPoolMember(database.db, "pm", "va", "d3", { partitionUuid: "part-2", partitionNumber: 2, wholeDisk: false })).toBe(true);
  });

  it("keeps the time a kept Mirror's side was first missed", () => {
    addMirrorAcrossTwoDisks();
    markMemberMissing(database.db, "pm", "va", NOW);

    removeDisk(database.db, "d1", LATER);

    expect(listPoolMembers(database.db, "pm").find((row) => row.vdevGuid === "va")?.missingSince).toBe(NOW);
  });

  it("deletes a Mirror whose other side is on no added Disk", () => {
    addDisk(database.db, { disk: disk("d1", "Photos"), pools: [] }, NOW);
    insertPool(database.db, pool("pn", "half", { layout: "mirror" }), [member("d1", "va"), member(null, "vb")], NOW);

    expect(removeDisk(database.db, "d1", LATER)).toEqual({ poolsRemoved: ["pn"], poolsKept: [] });
    expect(listPools(database.db)).toEqual([]);
    expect(listAllPoolMembers(database.db)).toEqual([]);
  });

  it("changes nothing when a Pool that goes still has sync jobs", () => {
    addTwoDisks();
    addJob("j1", "p1");

    expect(() => removeDisk(database.db, "d1", LATER)).toThrow(/FOREIGN KEY constraint failed/);

    expect(getPool(database.db, "p1")).toBeDefined();
    expect(getDisk(database.db, "d1")).toBeDefined();
    expect(listPoolMembers(database.db, "p1")).toMatchObject([{ diskId: "d1" }]);
  });
});

describe("removePoolMember", () => {
  it("forgets the leaving side's Disk when it holds no other Pool", () => {
    addTwoDisks();
    addDisk(database.db, { disk: disk("d3", "Spare"), pools: [] }, NOW);
    insertPool(database.db, pool("pm", "mirror", { layout: "mirror" }), [member("d3", "va"), member(null, "vb")], NOW);
    recordHealth(database.db, "d3", { report: { kind: "ata" }, unavailableReason: null, readAt: NOW });

    expect(removePoolMember(database.db, "pm", "va")).toEqual({ disk: { id: "d3", label: "Spare" }, fate: "forgotten" });

    expect(getDisk(database.db, "d3")).toBeUndefined();
    expect(getHealth(database.db, "d3")).toBeNull();
    expect(listPoolMembers(database.db, "pm").map((row) => row.vdevGuid)).toEqual(["vb"]);
  });

  it("keeps the leaving side's Disk when it holds another Pool", () => {
    addTwoDisks();
    insertPool(database.db, pool("pm", "mirror", { layout: "mirror" }), [member("d2", "va", partition(4)), member(null, "vb")], NOW);

    expect(removePoolMember(database.db, "pm", "va")).toEqual({ disk: { id: "d2", label: "Archive" }, fate: "kept" });

    expect(getDisk(database.db, "d2")).toBeDefined();
    expect(listPoolsOnDisk(database.db, "d2").map((row) => row.id)).toEqual(["p3", "p2"]);
  });

  it("removes a member on no Disk, and answers undefined for a member the Pool doesn't have", () => {
    addTwoDisks();
    insertPool(database.db, pool("pm", "mirror", { layout: "mirror" }), [member("d1", "va", partition(4)), member(null, "vb")], NOW);

    expect(removePoolMember(database.db, "pm", "vb")).toEqual({ disk: null, fate: null });
    expect(removePoolMember(database.db, "pm", "vb")).toBeUndefined();
    expect(removePoolMember(database.db, "p1", "va")).toBeUndefined();
    expect(listPoolMembers(database.db, "pm").map((row) => row.vdevGuid)).toEqual(["va"]);
    expect(getDisk(database.db, "d1")).toBeDefined();
  });
});

describe("markMemberLost", () => {
  it("marks only a member on no Disk, once", () => {
    addDisk(
      database.db,
      {
        disk: disk("d1", "Photos"),
        pools: [{ pool: pool("p1", "tank", { layout: "mirror" }), members: [member("d1", "v1"), member(null, "v2")] }],
      },
      NOW,
    );

    expect(markMemberLost(database.db, "p1", "v1", NOW)).toBe(false);
    expect(markMemberLost(database.db, "p1", "v9", NOW)).toBe(false);
    expect(markMemberLost(database.db, "p1", "v2", NOW)).toBe(true);
    expect(markMemberLost(database.db, "p1", "v2", LATER)).toBe(false);
    expect(listPoolMembers(database.db, "p1").map((row) => [row.vdevGuid, row.missingSince])).toEqual([
      ["v1", null],
      ["v2", NOW],
    ]);
  });
});

describe("fillPoolMember", () => {
  beforeEach(() => {
    addDisk(
      database.db,
      {
        disk: disk("d1", "Photos"),
        pools: [
          { pool: pool("p1", "tank"), members: [member("d1", null, { partitionUuid: null, partitionNumber: null, wholeDisk: null })] },
        ],
      },
      NOW,
    );
  });

  it("fills a member whose device facts are unknown, once", () => {
    const device = { vdevGuid: "v1", partitionUuid: "part-1", partitionNumber: 2, wholeDisk: false };
    expect(fillPoolMember(database.db, "p1", "d1", device)).toBe(true);
    expect(listPoolMembers(database.db, "p1")).toEqual([{ poolId: "p1", diskId: "d1", ...device, missingSince: null }]);

    expect(fillPoolMember(database.db, "p1", "d1", { vdevGuid: "other", partitionUuid: null, partitionNumber: 2, wholeDisk: true })).toBe(
      false,
    );
    expect(listPoolMembers(database.db, "p1")[0]).toMatchObject(device);
  });

  it("refreshes only the partition number once the facts are known, when a wake finds a different one", () => {
    fillPoolMember(database.db, "p1", "d1", { vdevGuid: "v1", partitionUuid: "part-1", partitionNumber: 2, wholeDisk: false });

    expect(fillPoolMember(database.db, "p1", "d1", { vdevGuid: "v1", partitionUuid: "part-9", partitionNumber: 3, wholeDisk: false })).toBe(
      true,
    );
    expect(listPoolMembers(database.db, "p1")[0]).toMatchObject({ vdevGuid: "v1", partitionUuid: "part-1", partitionNumber: 3 });
    expect(fillPoolMember(database.db, "p1", "d1", { vdevGuid: "v1", partitionUuid: "part-1", partitionNumber: 3, wholeDisk: false })).toBe(
      false,
    );
  });

  it("changes nothing for another Pool or Disk", () => {
    expect(fillPoolMember(database.db, "p1", "d2", { vdevGuid: "v1", partitionUuid: null, partitionNumber: null, wholeDisk: true })).toBe(
      false,
    );
    expect(fillPoolMember(database.db, "p2", "d1", { vdevGuid: "v1", partitionUuid: null, partitionNumber: null, wholeDisk: true })).toBe(
      false,
    );
    expect(listPoolMembers(database.db, "p1")[0]).toMatchObject({
      vdevGuid: null,
      partitionUuid: null,
      partitionNumber: null,
      wholeDisk: null,
    });
  });
});

describe("mirror members", () => {
  /** Disk d1 with Mirror p1, whose other side v2 is on no added Disk, and Disk d2 added with no Pool. */
  beforeEach(() => {
    addDisk(
      database.db,
      {
        disk: disk("d1", "Photos"),
        pools: [{ pool: pool("p1", "tank", { layout: "mirror" }), members: [member("d1", "v1"), member(null, "v2", { wholeDisk: null })] }],
      },
      NOW,
    );
    addDisk(database.db, { disk: disk("d2", "Archive"), pools: [] }, NOW);
  });

  it("links the member on no Disk by its vdev GUID, with its device facts, once", () => {
    const device = { partitionUuid: "part-2", partitionNumber: 2, wholeDisk: false };
    expect(linkPoolMember(database.db, "p1", "v2", "d2", device)).toBe(true);
    expect(listPoolMembers(database.db, "p1")).toEqual([
      { poolId: "p1", diskId: "d1", vdevGuid: "v1", partitionUuid: null, partitionNumber: null, wholeDisk: true, missingSince: null },
      { poolId: "p1", diskId: "d2", vdevGuid: "v2", ...device, missingSince: null },
    ]);
    expect(listPoolsOnDisk(database.db, "d2").map((row) => row.id)).toEqual(["p1"]);

    expect(linkPoolMember(database.db, "p1", "v2", "d1", device)).toBe(false);
    expect(linkPoolMember(database.db, "p1", "v1", "d2", device)).toBe(false);
    expect(linkPoolMember(database.db, "p1", "v9", "d2", device)).toBe(false);
  });

  it("adds a member to a stored Pool and changes its layout", () => {
    addDisk(database.db, { disk: disk("d3", "Spare"), pools: [{ pool: pool("p3", "solo"), members: [member("d3", "v3")] }] }, NOW);

    addPoolMember(database.db, "p3", member(null, "v4", { wholeDisk: null }));
    setPoolLayout(database.db, "p3", "mirror", LATER);

    expect(getPool(database.db, "p3")).toMatchObject({ layout: "mirror", updatedAt: LATER });
    expect(listPoolMembers(database.db, "p3").map((row) => [row.diskId, row.vdevGuid])).toEqual([
      ["d3", "v3"],
      [null, "v4"],
    ]);
    expect(() => addPoolMember(database.db, "p3", member(null, "v4"))).toThrow(/unique/i);
  });

  it("marks a member missing once, keeping when it was first missed, and clears every member", () => {
    expect(markMemberMissing(database.db, "p1", "v2", NOW)).toBe(true);
    expect(markMemberMissing(database.db, "p1", "v2", LATER)).toBe(false);
    expect(markMemberMissing(database.db, "p1", "v9", LATER)).toBe(false);
    expect(listPoolMembers(database.db, "p1").map((row) => row.missingSince)).toEqual([null, NOW]);

    expect(clearMembersMissing(database.db, "p1")).toBe(true);
    expect(clearMembersMissing(database.db, "p1")).toBe(false);
    expect(listPoolMembers(database.db, "p1").map((row) => row.missingSince)).toEqual([null, null]);
  });
});

describe("pool problem and space", () => {
  it("records a problem and the space on one Pool, and clears the problem", () => {
    addTwoDisks();

    setPoolProblem(database.db, "p1", { code: "export-failed", message: "pool is busy", at: NOW });
    recordPoolSpace(database.db, "p1", { sizeBytes: 100, allocatedBytes: 40, at: LATER });
    expect(getPool(database.db, "p1")).toMatchObject({
      problemCode: "export-failed",
      problemMessage: "pool is busy",
      problemAt: NOW,
      sizeBytes: 100,
      allocatedBytes: 40,
      spaceAt: LATER,
    });
    expect(getPool(database.db, "p2")).toMatchObject({ problemCode: null, sizeBytes: null, spaceAt: null });
    // A Pool's problem isn't its Disk's.
    expect(getDisk(database.db, "d1")?.problemCode).toBeNull();

    clearPoolProblem(database.db, "p1");
    expect(getPool(database.db, "p1")).toMatchObject({ problemCode: null, problemMessage: null, problemAt: null, sizeBytes: 100 });
  });
});

describe("pool retention", () => {
  it("keeps 7 days, 4 weeks, 6 months and 0 years on a new Pool, and has none for an unknown one", () => {
    addTwoDisks();

    expect(getPoolRetention(database.db, "p1")).toEqual({ days: 7, weeks: 4, months: 6, years: 0 });
    expect(getPoolRetention(database.db, "nope")).toBeNull();
  });

  it("saves a policy for one Pool only, even beside another Pool on the same Disk", () => {
    addTwoDisks();

    savePoolRetention(database.db, "p2", { days: 0, weeks: 12, months: 999, years: 3 });
    expect(getPoolRetention(database.db, "p2")).toEqual({ days: 0, weeks: 12, months: 999, years: 3 });
    expect(getPoolRetention(database.db, "p3")).toEqual({ days: 7, weeks: 4, months: 6, years: 0 });
    expect(getPoolRetention(database.db, "p1")).toEqual({ days: 7, weeks: 4, months: 6, years: 0 });
  });
});

describe("dataset retention", () => {
  const yearly = { days: 0, weeks: 0, months: 12, years: 5 };

  it("saves, replaces and removes a dataset's own policy, per Pool", () => {
    addTwoDisks();

    saveDatasetRetention(database.db, "p2", "backups", { days: 7, weeks: 0, months: 0, years: 0 }, NOW);
    saveDatasetRetention(database.db, "p2", "backups", yearly, LATER);
    saveDatasetRetention(database.db, "p2", "backups/photos", { days: 1, weeks: 0, months: 0, years: 0 }, NOW);
    expect(listDatasetRetention(database.db, "p2")).toEqual([
      { datasetPath: "backups", policy: yearly },
      { datasetPath: "backups/photos", policy: { days: 1, weeks: 0, months: 0, years: 0 } },
    ]);
    expect(listDatasetRetention(database.db, "p3")).toEqual([]);

    saveDatasetRetention(database.db, "p2", "backups/photos", null, NOW);
    expect(listDatasetRetention(database.db, "p2")).toEqual([{ datasetPath: "backups", policy: yearly }]);
  });

  it("refuses a policy for an unknown Pool", () => {
    expect(() => {
      saveDatasetRetention(database.db, "nope", "backups", yearly, NOW);
    }).toThrow(/foreign key/i);
  });

  it("is deleted with its Pool, and kept when only the Disk is deleted", () => {
    addTwoDisks();
    saveDatasetRetention(database.db, "p1", "backups", yearly, NOW);

    database.db.delete(disks).run();
    expect(listDatasetRetention(database.db, "p1")).toEqual([{ datasetPath: "backups", policy: yearly }]);

    database.db.delete(pools).run();
    expect(listDatasetRetention(database.db, "p1")).toEqual([]);
  });
});

describe("moving and deleting dataset retention", () => {
  const daily = { days: 1, weeks: 0, months: 0, years: 0 };
  const weekly = { days: 0, weeks: 1, months: 0, years: 0 };
  const monthly = { days: 0, weeks: 0, months: 1, years: 0 };
  const yearly = { days: 0, weeks: 0, months: 0, years: 1 };

  beforeEach(() => {
    addTwoDisks();
    saveDatasetRetention(database.db, "p1", "docs", daily, NOW);
    saveDatasetRetention(database.db, "p1", "docs/a", weekly, NOW);
    saveDatasetRetention(database.db, "p1", "docs/a/b", monthly, NOW);
    saveDatasetRetention(database.db, "p1", "docs-old", yearly, NOW);
    saveDatasetRetention(database.db, "p1", "docsx/a", yearly, NOW);
    saveDatasetRetention(database.db, "p2", "docs", yearly, NOW);
  });

  it("moves the dataset's rows and its children's to the new path, leaving a sibling that starts the same", () => {
    expect(moveDatasetRetention(database.db, "p1", "docs", "papers/docs", LATER)).toBe(3);
    expect(listDatasetRetention(database.db, "p1")).toEqual([
      { datasetPath: "docs-old", policy: yearly },
      { datasetPath: "docsx/a", policy: yearly },
      { datasetPath: "papers/docs", policy: daily },
      { datasetPath: "papers/docs/a", policy: weekly },
      { datasetPath: "papers/docs/a/b", policy: monthly },
    ]);
    expect(listDatasetRetention(database.db, "p2")).toEqual([{ datasetPath: "docs", policy: yearly }]);
  });

  it("replaces stale rows at the target path and below it", () => {
    saveDatasetRetention(database.db, "p1", "new", yearly, NOW);
    saveDatasetRetention(database.db, "p1", "new/a", yearly, NOW);
    saveDatasetRetention(database.db, "p1", "new/stale", yearly, NOW);
    saveDatasetRetention(database.db, "p1", "newer", yearly, NOW);

    moveDatasetRetention(database.db, "p1", "docs", "new", LATER);
    expect(listDatasetRetention(database.db, "p1")).toEqual([
      { datasetPath: "docs-old", policy: yearly },
      { datasetPath: "docsx/a", policy: yearly },
      { datasetPath: "new", policy: daily },
      { datasetPath: "new/a", policy: weekly },
      { datasetPath: "new/a/b", policy: monthly },
      { datasetPath: "newer", policy: yearly },
    ]);
  });

  it("moves a child alone, and treats LIKE wildcards as plain characters", () => {
    saveDatasetRetention(database.db, "p1", "d_cs", yearly, NOW);
    expect(moveDatasetRetention(database.db, "p1", "docs/a", "docs/z", LATER)).toBe(2);
    expect(moveDatasetRetention(database.db, "p1", "d_cs", "e", LATER)).toBe(1);
    expect(listDatasetRetention(database.db, "p1").map((row) => row.datasetPath)).toEqual([
      "docs",
      "docs-old",
      "docs/z",
      "docs/z/b",
      "docsx/a",
      "e",
    ]);
  });

  it("deletes the dataset's rows and its children's, and nothing else", () => {
    expect(deleteDatasetRetention(database.db, "p1", "docs")).toBe(3);
    expect(listDatasetRetention(database.db, "p1")).toEqual([
      { datasetPath: "docs-old", policy: yearly },
      { datasetPath: "docsx/a", policy: yearly },
    ]);
    expect(listDatasetRetention(database.db, "p2")).toEqual([{ datasetPath: "docs", policy: yearly }]);
    expect(deleteDatasetRetention(database.db, "p1", "d%")).toBe(0);
  });
});
