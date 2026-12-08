import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperOperations } from "@notlost/contracts";
import { ZfsOperationFailed } from "@notlost/host";
import { RealZfsPort, ZfsFileSystem, type CommandResult, type CommandRunner, type StreamHandle } from "@notlost/host/real";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HelperFailure, toHelperFailure } from "../failure.ts";
import { poolLockKey } from "../locks.ts";
import { createTestHost, readOnlyRefusal, reopenReadOnly, type TestHost, type TestHostOptions } from "../testing/context.ts";
import { zfsHandlers } from "./zfs.ts";

const call = { signal: new AbortController().signal };
const SNAPSHOT = "notlost-manual-20260101T000000Z";
/** A name another tool gave, such as sanoid's: allowed for hold, release and destroy (snapshots 0005). */
const OTHER = "autosnap_2026-01-01_00:00:00_daily";

let directory: string;
let host: TestHost;
let tankGuid: string;

let setUpCount = 0;

// Each call gets its own database directory, so a test can rebuild the host with other options.
function setUp(options: Partial<TestHostOptions> = {}): void {
  const tmpDir = join(directory, String(++setUpCount));
  mkdirSync(tmpDir);
  host = createTestHost({ tmpDir, ...options });
  tankGuid = host.fakes.zfsHost.addPool({
    name: "tank",
    guid: "111",
    imported: true,
    datasets: [{ name: "data" }, { name: "data/child" }, { name: "other" }, { name: "vm", type: "zvol" }],
  });
  host.seedDisk({ poolName: "tank", poolGuid: tankGuid });
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-zfs-"));
  setUp();
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

const handlers = () => zfsHandlers(host.context);

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HelperFailure) return error.code;
    throw error;
  }
  return "none";
}

/** Holds the next call of a port method open until `release` runs. */
function slowDown<Port extends object>(port: Port, method: keyof Port): () => void {
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  const original: unknown = port[method];
  if (typeof original !== "function") throw new Error("Not a method.");
  Reflect.set(port, method, async (...args: unknown[]) => {
    await gate;
    return Reflect.apply(original, port, args);
  });
  return release;
}

async function snapshotNames(): Promise<string[]> {
  return [...new Set((await host.fakes.zfs.listSnapshots("tank")).map((snapshot) => snapshot.name))];
}

describe("read-only operations", () => {
  it("pass the host's answers through and satisfy the result schemas", async () => {
    host.fakes.zfsHost.addPool({ name: "other", guid: "222" });
    const importable = await handlers()["pool.listImportable"]({}, call);
    expect(importable.pools.map((pool) => pool.name)).toEqual(["other"]);
    expect(helperOperations["pool.listImportable"].result.safeParse(importable).success).toBe(true);
    const imported = await handlers()["pool.listImported"]({}, call);
    expect(helperOperations["pool.listImported"].result.safeParse(imported).success).toBe(true);
    const version = await handlers()["zfs.version"]({}, call);
    expect(helperOperations["zfs.version"].result.safeParse(version).success).toBe(true);
    const datasets = await handlers()["dataset.list"]({ pool: "tank" }, call);
    expect(datasets.datasets.map((dataset) => [dataset.name, dataset.type])).toEqual([
      ["tank", "filesystem"],
      ["tank/data", "filesystem"],
      ["tank/data/child", "filesystem"],
      ["tank/other", "filesystem"],
      ["tank/vm", "zvol"],
    ]);
    expect(helperOperations["dataset.list"].result.safeParse(datasets).success).toBe(true);
  });

  it("lists each pool's layout and members as the labels give them", async () => {
    const members = [
      { vdevGuid: "31", disk: "sdb", partitionUuid: "7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917", partitionNumber: 2, wholeDisk: false },
      { vdevGuid: "32", disk: "sdc", partitionUuid: null, partitionNumber: null, wholeDisk: true },
    ];
    host.fakes.zfsHost.addPool({ name: "mirrored", guid: "333", members });
    const importable = await handlers()["pool.listImportable"]({}, call);
    expect(importable.pools).toEqual([
      {
        name: "mirrored",
        guid: "333",
        state: "ONLINE",
        heldElsewhere: false,
        devices: ["sdb", "sdc"],
        layout: "mirror",
        members,
        absentMembers: [],
      },
    ]);
    const imported = await handlers()["pool.listImported"]({}, call);
    expect(imported.pools.map(({ name, layout, members: listed }) => ({ name, layout, members: listed }))).toEqual([
      { name: "tank", layout: "single", members: [] },
    ]);
  });

  it("lists the vdev GUID of a mirror's missing side as an absent member", async () => {
    const member = { vdevGuid: "31", disk: "sdb", partitionUuid: null, partitionNumber: null, wholeDisk: true };
    host.fakes.zfsHost.addPool({ name: "degraded", guid: "333", members: [member], absentMembers: ["32"] });
    const importable = await handlers()["pool.listImportable"]({}, call);
    expect(importable.pools).toEqual([
      {
        name: "degraded",
        guid: "333",
        state: "ONLINE",
        heldElsewhere: false,
        devices: ["sdb"],
        layout: "mirror",
        members: [member],
        absentMembers: ["32"],
      },
    ]);
    expect(helperOperations["pool.listImportable"].result.safeParse(importable).success).toBe(true);
  });
});

describe("known and system pools", () => {
  it("refuses a pool that is not imported with NotFound", async () => {
    expect(await codeOf(handlers()["dataset.list"]({ pool: "ghost" }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["zfs.listSnapshots"]({ pool: "ghost" }, call))).toBe("NotFound");
  });

  it("refuses an imported pool that is not in the disks table with NotAllowed", async () => {
    host.fakes.zfsHost.addPool({ name: "stranger", guid: "333", imported: true });
    expect(await codeOf(handlers()["dataset.list"]({ pool: "stranger" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["pool.export"]({ pool: "stranger" }, call))).toBe("NotAllowed");
  });

  it("refuses a protected pool even when a disks row names it", async () => {
    setUp({ protectedPools: ["tank"] });
    expect(await codeOf(handlers()["zfs.listSnapshots"]({ pool: "tank" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["pool.export"]({ pool: "tank" }, call))).toBe("NotAllowed");
  });

  it("refuses the root pool even when a disks row names it", async () => {
    setUp({ rootPool: "tank" });
    expect(await codeOf(handlers()["dataset.mount"]({ dataset: "tank/data" }, call))).toBe("NotAllowed");
  });

  it("refuses a system pool before looking at the disks table", async () => {
    setUp({ rootPool: "rpool", protectedPools: ["bpool"] });
    host.fakes.zfsHost.addPool({ name: "rpool", guid: "444", imported: true });
    host.fakes.zfsHost.addPool({ name: "bpool", guid: "555" });
    expect(await codeOf(handlers()["dataset.list"]({ pool: "rpool" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["pool.import"]({ guid: "555" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["pool.importForce"]({ guid: "555" }, call))).toBe("NotAllowed");
  });
});

describe("contract schemas carry the syntax rules", () => {
  it("rejects a pool or dataset name with a leading dash", () => {
    expect(helperOperations["dataset.list"].arguments.safeParse({ pool: "-r" }).success).toBe(false);
    expect(helperOperations["dataset.mount"].arguments.safeParse({ dataset: "-a" }).success).toBe(false);
  });

  it("rejects injection strings in names and bus ids", () => {
    for (const pool of ["tank; rm -rf /", "$(reboot)", "tank\nx", "tank`id`"]) {
      expect(helperOperations["pool.export"].arguments.safeParse({ pool }).success).toBe(false);
    }
    expect(helperOperations["dataset.mount"].arguments.safeParse({ dataset: "tank/$(reboot)" }).success).toBe(false);
  });

  it("accepts only the app's names for a new snapshot, and any valid name for hold, release and destroy", () => {
    expect(helperOperations["zfs.snapshot"].arguments.safeParse({ dataset: "tank", name: OTHER }).success).toBe(false);
    expect(helperOperations["zfs.snapshot"].arguments.safeParse({ dataset: "tank", name: SNAPSHOT }).success).toBe(true);
    expect(helperOperations["zfs.hold"].arguments.safeParse({ dataset: "tank/data", name: OTHER }).success).toBe(true);
    expect(helperOperations["zfs.release"].arguments.safeParse({ dataset: "tank/data", name: "-r" }).success).toBe(false);
    const destroy = helperOperations["zfs.destroySnapshots"].arguments;
    expect(destroy.safeParse({ targets: [{ dataset: "tank/data", name: OTHER }], dryRun: true }).success).toBe(true);
    expect(destroy.safeParse({ targets: [{ dataset: "-R", name: OTHER }], dryRun: true }).success).toBe(false);
    expect(destroy.safeParse({ pool: "tank", names: [SNAPSHOT], dryRun: true }).success).toBe(false);
  });
});
describe("pool.import and pool.importForce", () => {
  beforeEach(() => {
    host.fakes.zfsHost.addPool({ name: "backup", guid: "777" });
  });

  it("refuses a GUID that is not importable", async () => {
    expect(await codeOf(handlers()["pool.import"]({ guid: "999" }, call))).toBe("NotFound");
  });

  it("imports a listed pool unforced and notes it as the helper's", async () => {
    expect(await handlers()["pool.import"]({ guid: "777" }, call)).toEqual({});
    expect((await host.fakes.fileSystem.listImportedPools()).map((pool) => pool.name)).toContain("backup");
    expect(host.context.guard.isKnownPoolGuid("777")).toBe(true);
  });

  it("never forces: a pool held elsewhere surfaces PoolInUseElsewhere", async () => {
    host.fakes.zfsHost.addPool({ name: "held", guid: "888", heldElsewhere: true });
    await expect(handlers()["pool.import"]({ guid: "888" }, call)).rejects.toMatchObject({ name: "PoolInUseElsewhere" });
    expect((await host.fakes.fileSystem.listImportedPools()).map((pool) => pool.name)).not.toContain("held");
  });

  it("forces only a known GUID", async () => {
    host.fakes.zfsHost.addPool({ name: "held", guid: "888", heldElsewhere: true });
    expect(await codeOf(handlers()["pool.importForce"]({ guid: "888" }, call))).toBe("NotAllowed");
    host.seedDisk({ poolName: "held", poolGuid: "888" });
    expect(await handlers()["pool.importForce"]({ guid: "888" }, call)).toEqual({});
    expect((await host.fakes.fileSystem.listImportedPools()).map((pool) => pool.name)).toContain("held");
  });

  it("answers Busy for a second import of the same pool while the first runs", async () => {
    const release = slowDown(host.fakes.fileSystem, "importPool");
    const first = handlers()["pool.import"]({ guid: "777" }, call);
    expect(await codeOf(handlers()["pool.import"]({ guid: "777" }, call))).toBe("Busy");
    release();
    await first;
  });
});

const side = (vdevGuid: string, disk: string) => ({ vdevGuid, disk, partitionUuid: null, partitionNumber: null, wholeDisk: true });
const importReadOnly = (guid = "777") => handlers()["pool.importReadOnly"]({ guid }, call);
const importedNames = async () => (await host.fakes.fileSystem.listImportedPools()).map((pool) => pool.name);

/** A stored two-way Mirror `backup` on leaves 21 and 22; the pool as the labels show it is `seed`'s. */
function storedMirror(seed: { members?: ReturnType<typeof side>[]; absentMembers?: string[]; heldElsewhere?: boolean } = {}): void {
  const { members = [side("21", "sdb")], absentMembers = ["22"], heldElsewhere = false } = seed;
  host.fakes.zfsHost.addPool({ name: "backup", guid: "777", members, absentMembers, heldElsewhere });
  const { poolId } = host.seedDisk({ poolName: "backup", poolGuid: "777", vdevGuid: "21" });
  if (poolId !== null) host.seedPoolMember(poolId, "22");
}

describe("pool.importReadOnly", () => {
  it("imports a stored Mirror's lone side read-only and notes it as the helper's", async () => {
    storedMirror();
    expect(await importReadOnly()).toEqual({});
    const imported = await handlers()["pool.listImported"]({}, call);
    expect(imported.pools.find((pool) => pool.name === "backup")).toMatchObject({ readOnly: true, absentMembers: ["22"] });
    expect(helperOperations["pool.listImported"].result.safeParse(imported).success).toBe(true);
    expect(host.context.guard.isKnownPoolGuid("777")).toBe(true);
  });

  it("refuses a GUID that isn't importable, such as a pool imported already", async () => {
    expect(await codeOf(importReadOnly("999"))).toBe("NotFound");
    expect(await codeOf(importReadOnly(tankGuid))).toBe("NotFound");
  });

  it("refuses a system pool before looking at the disks table", async () => {
    setUp({ protectedPools: ["backup"] });
    storedMirror();
    await expect(importReadOnly()).rejects.toMatchObject({ code: "NotAllowed", message: "backup is a system pool." });
    expect(await importedNames()).not.toContain("backup");
  });

  it("refuses a pool that isn't a stored Pool, even one the helper imported before", async () => {
    host.fakes.zfsHost.addPool({ name: "backup", guid: "777", members: [side("21", "sdb")], absentMembers: ["22"] });
    host.context.guard.noteImported("777");
    await expect(importReadOnly()).rejects.toMatchObject({ code: "NotAllowed", message: "Pool backup is not a stored Pool." });
  });

  it("refuses a pool that isn't a two-way Mirror", async () => {
    host.fakes.zfsHost.addPool({ name: "single", guid: "777", members: [side("21", "sdb")] });
    host.seedDisk({ poolName: "single", poolGuid: "777", vdevGuid: "21" });
    await expect(importReadOnly()).rejects.toMatchObject({ code: "NotAllowed", reason: "unsupported-layout" });
    expect(await importedNames()).not.toContain("single");
  });

  it("refuses a Mirror with both sides present: it is imported as usual", async () => {
    storedMirror({ members: [side("21", "sdb"), side("22", "sdc")], absentMembers: [] });
    await expect(importReadOnly()).rejects.toMatchObject({
      code: "NotAllowed",
      message: "Pool backup doesn't have exactly one side present: only a lone side opens read-only.",
    });
    expect(await importedNames()).not.toContain("backup");
  });

  it("refuses a side that isn't a stored member, present or absent", async () => {
    storedMirror({ members: [side("23", "sdb")], absentMembers: ["22"] });
    await expect(importReadOnly()).rejects.toMatchObject({
      code: "NotAllowed",
      message: "Pool backup has a side 23, which isn't a stored member of it.",
    });
    setUp();
    storedMirror({ members: [side("21", "sdb")], absentMembers: ["24"] });
    expect(await codeOf(importReadOnly())).toBe("NotAllowed");
    expect(await importedNames()).not.toContain("backup");
  });

  it("never forces: a pool held elsewhere is PoolInUseElsewhere and stays unimported", async () => {
    storedMirror({ heldElsewhere: true });
    expect(await codeOf(importReadOnly())).toBe("PoolInUseElsewhere");
    expect(await importedNames()).not.toContain("backup");
  });

  it("answers Busy while the pool's lock is held", async () => {
    storedMirror();
    await host.context.locks.run(poolLockKey("777"), async () => {
      expect(await codeOf(importReadOnly())).toBe("Busy");
    });
    expect(await importedNames()).not.toContain("backup");
  });
});

describe("pool.export", () => {
  it("exports an idle known pool", async () => {
    expect(await handlers()["pool.export"]({ pool: "tank" }, call)).toEqual({});
    expect(await host.fakes.fileSystem.listImportedPools()).toEqual([]);
  });

  it.each(["rsync", "files"] as const)("is Busy while %s uses the pool", async (user) => {
    const end = host.context.poolUse.begin("tank", user);
    expect(await codeOf(handlers()["pool.export"]({ pool: "tank" }, call))).toBe("Busy");
    expect((await host.fakes.fileSystem.listImportedPools()).length).toBe(1);
    end();
    await handlers()["pool.export"]({ pool: "tank" }, call);
  });

  it("answers Busy for a second export while the first runs", async () => {
    const release = slowDown(host.fakes.fileSystem, "exportPool");
    const first = handlers()["pool.export"]({ pool: "tank" }, call);
    expect(await codeOf(handlers()["pool.export"]({ pool: "tank" }, call))).toBe("Busy");
    release();
    await first;
  });
});

async function tankScan() {
  return (await host.fakes.fileSystem.poolStatus("tank")).scan;
}

describe("pool.status and pool.scrub", () => {
  it("reads an imported pool's status, satisfying the result schema", async () => {
    host.fakes.zfsHost.addPool({ name: "backup", guid: "222", imported: true, devices: ["sdb"] });
    host.seedDisk({ poolName: "backup", poolGuid: "222" });
    const result = await handlers()["pool.status"]({ pool: "backup" }, call);
    expect(result.status).toMatchObject({ state: "online", members: [{ device: "sdb", state: "online" }], scan: null, dataErrors: 0 });
    expect(helperOperations["pool.status"].result.safeParse(result).success).toBe(true);
  });

  it("starts and stops a scrub, each twice", async () => {
    expect(await handlers()["pool.scrub"]({ pool: "tank", action: "start" }, call)).toEqual({});
    await handlers()["pool.scrub"]({ pool: "tank", action: "start" }, call);
    expect(await tankScan()).toMatchObject({ kind: "scrub", state: "running" });
    expect(await handlers()["pool.scrub"]({ pool: "tank", action: "stop" }, call)).toEqual({});
    await handlers()["pool.scrub"]({ pool: "tank", action: "stop" }, call);
    expect(await tankScan()).toMatchObject({ kind: "scrub", state: "canceled" });
  });

  it("surfaces the host's refusal of a scrub while the pool resilvers, answered Busy", async () => {
    host.fakes.zfsHost.seedScan("tank", {
      kind: "resilver",
      state: "running",
      progress: 0.5,
      startedAt: "2026-12-08T08:00:00.000Z",
      finishedAt: null,
      bytesRepaired: 0,
      errors: 0,
    });
    const scrub = handlers()["pool.scrub"];
    const failure = await scrub({ pool: "tank", action: "start" }, call).catch((error: unknown) => error);
    expect(failure).toMatchObject({ name: "ZfsOperationFailed", reason: "busy", message: "cannot scrub tank: currently resilvering" });
    expect(toHelperFailure(failure).code).toBe("Busy");
  });

  it("refuses an unknown pool with NotAllowed", async () => {
    host.fakes.zfsHost.addPool({ name: "stranger", guid: "333", imported: true });
    expect(await codeOf(handlers()["pool.status"]({ pool: "stranger" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["pool.scrub"]({ pool: "stranger", action: "start" }, call))).toBe("NotAllowed");
    expect((await host.fakes.fileSystem.poolStatus("stranger")).scan).toBeNull();
  });

  it("refuses a pool that isn't imported with NotFound", async () => {
    host.fakes.zfsHost.addPool({ name: "asleep", guid: "444" });
    host.seedDisk({ poolName: "asleep", poolGuid: "444" });
    expect(await codeOf(handlers()["pool.status"]({ pool: "asleep" }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["pool.scrub"]({ pool: "asleep", action: "start" }, call))).toBe("NotFound");
  });

  it("refuses a system pool even when a disks row names it", async () => {
    setUp({ protectedPools: ["tank"] });
    expect(await codeOf(handlers()["pool.status"]({ pool: "tank" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["pool.scrub"]({ pool: "tank", action: "start" }, call))).toBe("NotAllowed");
    setUp({ rootPool: "tank" });
    expect(await codeOf(handlers()["pool.scrub"]({ pool: "tank", action: "stop" }, call))).toBe("NotAllowed");
    expect((await host.fakes.fileSystem.poolStatus("tank")).scan).toBeNull();
  });

  it("answers Busy for a second scrub call on the pool while the first runs", async () => {
    const release = slowDown(host.fakes.fileSystem, "startScrub");
    const first = handlers()["pool.scrub"]({ pool: "tank", action: "start" }, call);
    expect(await codeOf(handlers()["pool.scrub"]({ pool: "tank", action: "stop" }, call))).toBe("Busy");
    release();
    await first;
  });
});

describe("dataset.mount and dataset.unmount", () => {
  it("refuses a dataset the pool does not have", async () => {
    expect(await codeOf(handlers()["dataset.unmount"]({ dataset: "tank/missing" }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["dataset.mount"]({ dataset: "ghost/data" }, call))).toBe("NotFound");
  });

  it("unmounts and mounts a dataset", async () => {
    await handlers()["dataset.unmount"]({ dataset: "tank/data" }, call);
    expect((await host.fakes.fileSystem.listDatasets("tank")).find((dataset) => dataset.name === "tank/data")?.mounted).toBe(false);
    await handlers()["dataset.mount"]({ dataset: "tank/data" }, call);
    expect((await host.fakes.fileSystem.listDatasets("tank")).find((dataset) => dataset.name === "tank/data")?.mounted).toBe(true);
  });

  it("refuses to unmount while the pool is used, but still mounts", async () => {
    const end = host.context.poolUse.begin("tank", "rsync");
    expect(await codeOf(handlers()["dataset.unmount"]({ dataset: "tank/data" }, call))).toBe("Busy");
    await host.fakes.fileSystem.unmountDataset("tank/data");
    expect(await codeOf(handlers()["dataset.mount"]({ dataset: "tank/data" }, call))).toBe("none");
    end();
  });
});

/** Every `dataset@name` on the fake tank. */
async function snapshotTargets(): Promise<string[]> {
  return (await host.fakes.zfs.listSnapshots("tank")).map((snapshot) => snapshot.fullName).toSorted();
}

describe("known datasets", () => {
  // Each operation that takes a dataset, with arguments a test fills in.
  const datasetOperations = {
    snapshot: (dataset: string) => handlers()["zfs.snapshot"]({ dataset, name: SNAPSHOT }, call),
    hold: (dataset: string) => handlers()["zfs.hold"]({ dataset, name: SNAPSHOT }, call),
    release: (dataset: string) => handlers()["zfs.release"]({ dataset, name: SNAPSHOT }, call),
    listHolds: (dataset: string) => handlers()["zfs.listHolds"]({ dataset, name: SNAPSHOT }, call),
    destroy: (dataset: string) => handlers()["zfs.destroySnapshots"]({ targets: [{ dataset, name: SNAPSHOT }], dryRun: false }, call),
    dryRun: (dataset: string) => handlers()["zfs.destroySnapshots"]({ targets: [{ dataset, name: SNAPSHOT }], dryRun: true }, call),
  };
  const cases = Object.entries(datasetOperations);

  it.each(cases)("%s refuses a dataset of a pool that is not known", async (_, operation) => {
    host.fakes.zfsHost.addPool({ name: "stranger", guid: "333", imported: true, datasets: [{ name: "data" }] });
    host.fakes.zfsHost.addSnapshot({ dataset: "stranger/data", name: SNAPSHOT });
    expect(await codeOf(operation("stranger/data"))).toBe("NotAllowed");
    expect((await host.fakes.zfs.listSnapshots("stranger")).map((snapshot) => snapshot.holdCount)).toEqual([0]);
  });

  it.each(cases)("%s refuses a dataset of a system pool even when a disks row names it", async (_, operation) => {
    setUp({ rootPool: "tank" });
    host.fakes.zfsHost.addSnapshot({ dataset: "tank/data", name: SNAPSHOT });
    expect(await codeOf(operation("tank/data"))).toBe("NotAllowed");
    setUp({ protectedPools: ["tank"] });
    host.fakes.zfsHost.addSnapshot({ dataset: "tank/data", name: SNAPSHOT });
    expect(await codeOf(operation("tank/data"))).toBe("NotAllowed");
    expect(await snapshotTargets()).toEqual([`tank/data@${SNAPSHOT}`]);
  });

  it.each(cases)("%s refuses a dataset its pool does not list with NotFound", async (_, operation) => {
    // A snapshot under that name exists only in the fake's records, so the refusal is the dataset check's.
    host.fakes.zfsHost.addSnapshot({ dataset: "tank/ghost", name: SNAPSHOT });
    expect(await codeOf(operation("tank/ghost"))).toBe("NotFound");
    expect(await codeOf(operation("ghost"))).toBe("NotFound");
  });
});

describe("zfs.snapshot", () => {
  it("creates a snapshot even while a run uses the pool", async () => {
    const end = host.context.poolUse.begin("tank", "rsync");
    expect(await handlers()["zfs.snapshot"]({ dataset: "tank", name: SNAPSHOT }, call)).toEqual({});
    end();
    expect(await snapshotNames()).toEqual([SNAPSHOT]);
    expect(await snapshotTargets()).toHaveLength(5);
  });

  it("is recursive below a child dataset only", async () => {
    await handlers()["zfs.snapshot"]({ dataset: "tank/data", name: SNAPSHOT }, call);
    expect(await snapshotTargets()).toEqual([`tank/data/child@${SNAPSHOT}`, `tank/data@${SNAPSHOT}`]);
  });

  it("snapshots a zvol", async () => {
    await handlers()["zfs.snapshot"]({ dataset: "tank/vm", name: SNAPSHOT }, call);
    expect(await snapshotTargets()).toEqual([`tank/vm@${SNAPSHOT}`]);
  });

  it("passes a label with shell syntax literally to the port", async () => {
    const label = "x; rm -rf / $(reboot) `id`";
    expect(helperOperations["zfs.snapshot"].arguments.safeParse({ dataset: "tank", name: SNAPSHOT, label }).success).toBe(true);
    await handlers()["zfs.snapshot"]({ dataset: "tank", name: SNAPSHOT, label }, call);
    expect((await host.fakes.zfs.listSnapshots("tank")).every((snapshot) => snapshot.label === label)).toBe(true);
  });

  it("rejects a label with control characters in the schema", () => {
    expect(helperOperations["zfs.snapshot"].arguments.safeParse({ dataset: "tank", name: SNAPSHOT, label: "a\nb" }).success).toBe(false);
  });

  it("answers Busy for a second mutation on the pool while the first runs", async () => {
    const release = slowDown(host.fakes.zfs, "createSnapshot");
    const first = handlers()["zfs.snapshot"]({ dataset: "tank", name: SNAPSHOT }, call);
    expect(await codeOf(handlers()["zfs.snapshot"]({ dataset: "tank/other", name: "notlost-auto-20260102T000000Z" }, call))).toBe("Busy");
    release();
    await first;
  });
});

describe("zfs.hold, zfs.release and zfs.listHolds", () => {
  beforeEach(() => {
    host.fakes.zfsHost.addSnapshot({ dataset: "tank", name: SNAPSHOT });
    host.fakes.zfsHost.addSnapshot({ dataset: "tank/data", name: SNAPSHOT });
    host.fakes.zfsHost.addSnapshot({ dataset: "tank/data/child", name: OTHER });
  });

  it("refuses a snapshot that does not exist on that dataset, even when another dataset has it", async () => {
    expect(await codeOf(handlers()["zfs.hold"]({ dataset: "tank", name: "notlost-auto-20260102T000000Z" }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["zfs.hold"]({ dataset: "tank/other", name: SNAPSHOT }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["zfs.release"]({ dataset: "tank/data", name: OTHER }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["zfs.listHolds"]({ dataset: "tank/data/child", name: SNAPSHOT }, call))).toBe("NotFound");
  });

  it("holds, lists and releases one dataset's snapshot with the notlost tag", async () => {
    await handlers()["zfs.hold"]({ dataset: "tank/data", name: SNAPSHOT }, call);
    const { holds } = await handlers()["zfs.listHolds"]({ dataset: "tank/data", name: SNAPSHOT }, call);
    expect(holds.map((hold) => [hold.snapshot, hold.tag])).toEqual([[`tank/data@${SNAPSHOT}`, "notlost"]]);
    expect(helperOperations["zfs.listHolds"].result.safeParse({ holds }).success).toBe(true);
    expect((await handlers()["zfs.listHolds"]({ dataset: "tank", name: SNAPSHOT }, call)).holds).toEqual([]);
    await handlers()["zfs.release"]({ dataset: "tank/data", name: SNAPSHOT }, call);
    expect((await handlers()["zfs.listHolds"]({ dataset: "tank/data", name: SNAPSHOT }, call)).holds).toEqual([]);
  });

  it("accepts an Other name", async () => {
    await handlers()["zfs.hold"]({ dataset: "tank/data/child", name: OTHER }, call);
    expect((await handlers()["zfs.listHolds"]({ dataset: "tank/data/child", name: OTHER }, call)).holds).toHaveLength(1);
    await handlers()["zfs.release"]({ dataset: "tank/data/child", name: OTHER }, call);
    expect((await handlers()["zfs.listHolds"]({ dataset: "tank/data/child", name: OTHER }, call)).holds).toEqual([]);
  });
});

const target = (dataset: string, name: string) => ({ dataset, name });

describe("zfs.destroySnapshots", () => {
  const second = "notlost-auto-20260102T000000Z";

  beforeEach(() => {
    host.fakes.zfsHost.addSnapshot({ dataset: "tank", name: SNAPSHOT });
    host.fakes.zfsHost.addSnapshot({ dataset: "tank/data", name: SNAPSHOT });
    host.fakes.zfsHost.addSnapshot({ dataset: "tank", name: second });
    host.fakes.zfsHost.addSnapshot({ dataset: "tank/data/child", name: OTHER });
  });

  it("does not remove anything in a dry run", async () => {
    const { results } = await handlers()["zfs.destroySnapshots"]({ targets: [target("tank", SNAPSHOT)], dryRun: true }, call);
    expect(results).toEqual([expect.objectContaining({ dataset: "tank", name: SNAPSHOT, ok: true, candidates: [`tank@${SNAPSHOT}`] })]);
    expect(await snapshotTargets()).toContain(`tank@${SNAPSHOT}`);
  });

  it("answers a dry run's combined total over the targets that passed", async () => {
    host.fakes.zfsHost.addSnapshot({ dataset: "tank", name: "notlost-auto-20260103T000000Z", usedBytes: 7 });
    host.fakes.zfsHost.addSnapshot({ dataset: "tank/other", name: "notlost-auto-20260103T000000Z", usedBytes: 5 });
    const targets = [target("tank", "notlost-auto-20260103T000000Z"), target("tank/other", "notlost-auto-20260103T000000Z")];
    const outcome = await handlers()["zfs.destroySnapshots"]({ targets, dryRun: true }, call);
    expect(outcome.totalReclaimBytes).toBe(12);
    expect(helperOperations["zfs.destroySnapshots"].result.safeParse(outcome).success).toBe(true);
  });

  it("destroys each target once, on its dataset alone", async () => {
    const targets = [target("tank/data", SNAPSHOT), target("tank/data", SNAPSHOT)];
    const outcome = await handlers()["zfs.destroySnapshots"]({ targets, dryRun: false }, call);
    expect(outcome.results.map((result) => [result.dataset, result.name])).toEqual([["tank/data", SNAPSHOT]]);
    expect(outcome.totalReclaimBytes).toBeNull();
    expect(helperOperations["zfs.destroySnapshots"].result.safeParse(outcome).success).toBe(true);
    expect(helperOperations["zfs.destroySnapshots"].result.safeParse({ results: outcome.results }).success).toBe(false);
    expect(await snapshotTargets()).toEqual([`tank/data/child@${OTHER}`, `tank@${SNAPSHOT}`, `tank@${second}`].toSorted());
  });

  it("accepts an Other name", async () => {
    const outcome = await handlers()["zfs.destroySnapshots"]({ targets: [target("tank/data/child", OTHER)], dryRun: false }, call);
    expect(outcome.results).toEqual([expect.objectContaining({ ok: true })]);
    expect(await snapshotTargets()).not.toContain(`tank/data/child@${OTHER}`);
  });

  it("refuses with NotFound, destroying nothing, when a snapshot is missing on its dataset", async () => {
    // tank/other has no snapshot of that name, though tank and tank/data have.
    const targets = [target("tank", SNAPSHOT), target("tank/other", SNAPSHOT)];
    await expect(handlers()["zfs.destroySnapshots"]({ targets, dryRun: false }, call)).rejects.toThrow(`tank/other@${SNAPSHOT}`);
    expect(await codeOf(handlers()["zfs.destroySnapshots"]({ targets, dryRun: true }, call))).toBe("NotFound");
    expect(await snapshotTargets()).toContain(`tank@${SNAPSHOT}`);
  });

  it("refuses targets on two pools with InvalidArguments, destroying nothing", async () => {
    const otherGuid = host.fakes.zfsHost.addPool({ name: "backup", guid: "222", imported: true });
    host.seedDisk({ poolName: "backup", poolGuid: otherGuid });
    host.fakes.zfsHost.addSnapshot({ dataset: "backup", name: SNAPSHOT });
    const targets = [target("tank", SNAPSHOT), target("backup", SNAPSHOT)];
    expect(await codeOf(handlers()["zfs.destroySnapshots"]({ targets, dryRun: false }, call))).toBe("InvalidArguments");
    expect(await codeOf(handlers()["zfs.destroySnapshots"]({ targets, dryRun: true }, call))).toBe("InvalidArguments");
    expect(await snapshotTargets()).toContain(`tank@${SNAPSHOT}`);
    expect(await host.fakes.zfs.listSnapshots("backup")).toHaveLength(1);
  });

  it("is allowed while the pool is used", async () => {
    const end = host.context.poolUse.begin("tank", "rsync");
    await handlers()["zfs.destroySnapshots"]({ targets: [target("tank", second)], dryRun: false }, call);
    end();
    expect(await snapshotNames()).not.toContain(second);
  });

  it("answers Busy for a second destroy while the first runs, but lets a dry run through", async () => {
    const release = slowDown(host.fakes.zfs, "destroySnapshots");
    const first = handlers()["zfs.destroySnapshots"]({ targets: [target("tank", SNAPSHOT)], dryRun: false }, call);
    expect(await codeOf(handlers()["zfs.destroySnapshots"]({ targets: [target("tank", second)], dryRun: false }, call))).toBe("Busy");
    const dryRun = handlers()["zfs.destroySnapshots"]({ targets: [target("tank", second)], dryRun: true }, call);
    release();
    await first;
    expect((await dryRun).results[0]?.ok).toBe(true);
  });
});

/**
 * A host as the real port sees it: `zpool list`, `zfs list` of datasets and of snapshots answer from a script, and
 * every other command (hold, release, destroy) succeeds and is recorded. It runs nothing.
 */
class ScriptedZfsHost implements CommandRunner {
  readonly argvs: (readonly string[])[] = [];

  run(argv: readonly string[]): Promise<CommandResult> {
    this.argvs.push(argv);
    return Promise.resolve({ exitCode: 0, stdout: this.answer(argv), stderr: "" });
  }

  stream(): StreamHandle {
    throw new Error("No stream in this host.");
  }

  /** The commands that change something: everything but the listings. */
  get mutations(): (readonly string[])[] {
    return this.argvs.filter((argv) => !(argv[1] === "list" || argv[1] === "status" || (argv[1] === "destroy" && argv[2] === "-nvp")));
  }

  private answer(argv: readonly string[]): string {
    const joined = argv.join(" ");
    if (joined.startsWith("zpool list")) return "tank\t111\t1000\t10\t990\tONLINE\toff\nstranger\t333\t1000\t10\t990\tONLINE\toff\n";
    if (joined.startsWith("zfs list -Hp -r -t filesystem,volume")) {
      const pool = argv.at(-1) ?? "";
      return [
        `${pool}\tfilesystem\tyes\t/${pool}\ton\toff\t1000\t990\tlz4\t0\toff\t-\t-`,
        `${pool}/data\tfilesystem\tyes\t/${pool}/data\ton\toff\t1000\t990\tlz4\t0\toff\t-\t-`,
        `${pool}/vm\tvolume\t-\t-\t-\toff\t1000\t990\tlz4\t-\toff\t1048576\t1048576`,
      ]
        .map((row) => `${row}\n`)
        .join("");
    }
    if (joined.startsWith("zfs list -Hp -t snapshot")) {
      const pool = argv.at(-1) ?? "";
      return [pool, `${pool}/data`, `${pool}/vm`]
        .flatMap((dataset) => [SNAPSHOT, OTHER].map((name) => `${dataset}@${name}\t1767225600\t0\t0\t0\t-\n`))
        .join("");
    }
    if (joined.startsWith("zfs destroy -nvp")) return `destroy\t${argv.at(-1) ?? ""}\nreclaim\t0\n`;
    return "";
  }
}

describe("a pool imported read-only", () => {
  beforeEach(async () => {
    host.fakes.zfsHost.addSnapshot({ dataset: "tank/data", name: SNAPSHOT });
    await reopenReadOnly(host.fakes, "tank");
  });

  it("refuses a scrub, a snapshot, a hold and a release, before any host command", async () => {
    await expect(handlers()["pool.scrub"]({ pool: "tank", action: "start" }, call)).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(handlers()["zfs.snapshot"]({ dataset: "tank/data", name: "notlost-manual-20260102T000000Z" }, call)).rejects.toMatchObject(
      readOnlyRefusal("tank"),
    );
    await expect(handlers()["zfs.hold"]({ dataset: "tank/data", name: SNAPSHOT }, call)).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(handlers()["zfs.release"]({ dataset: "tank/data", name: SNAPSHOT }, call)).rejects.toMatchObject(readOnlyRefusal("tank"));
    expect(await snapshotNames()).toEqual([SNAPSHOT]);
  });

  it("refuses a destroy of snapshots but plans a dry run", async () => {
    const targets = [target("tank/data", SNAPSHOT)];
    await expect(handlers()["zfs.destroySnapshots"]({ targets, dryRun: false }, call)).rejects.toMatchObject(readOnlyRefusal("tank"));
    const { results } = await handlers()["zfs.destroySnapshots"]({ targets, dryRun: true }, call);
    expect(results).toEqual([expect.objectContaining({ ok: true })]);
    expect(await snapshotNames()).toEqual([SNAPSHOT]);
  });

  it("still reads it: its datasets, snapshots and status", async () => {
    expect((await handlers()["dataset.list"]({ pool: "tank" }, call)).datasets.length).toBeGreaterThan(0);
    expect((await handlers()["zfs.listSnapshots"]({ pool: "tank" }, call)).snapshots).toHaveLength(1);
    expect((await handlers()["pool.status"]({ pool: "tank" }, call)).status.state).toBe("online");
  });

  it("answers the host's own refusal of a write as pool-read-only too", () => {
    const failure = toHelperFailure(new ZfsOperationFailed("read-only", "cannot create 'tank/x': pool is read-only"));
    expect(failure).toMatchObject({ code: "NotAllowed", reason: "pool-read-only" });
  });
});

describe("host argv of the snapshot operations", () => {
  let runner: ScriptedZfsHost;

  function setUpReal(options: Partial<TestHostOptions> = {}): void {
    runner = new ScriptedZfsHost();
    setUp({ ...options, zfsPort: new RealZfsPort({ runner }), fileSystemPort: new ZfsFileSystem({ runner }) });
  }

  beforeEach(() => setUpReal());

  it("never passes -r or -R to destroy, hold or release, and one dataset@name each", async () => {
    await handlers()["zfs.hold"]({ dataset: "tank/data", name: OTHER }, call);
    await handlers()["zfs.release"]({ dataset: "tank/data", name: OTHER }, call);
    const targets = [
      { dataset: "tank", name: SNAPSHOT },
      { dataset: "tank/data", name: OTHER },
      { dataset: "tank/vm", name: SNAPSHOT },
    ];
    await handlers()["zfs.destroySnapshots"]({ targets, dryRun: true }, call);
    await handlers()["zfs.destroySnapshots"]({ targets, dryRun: false }, call);
    const touching = runner.argvs.filter((argv) => ["hold", "release", "destroy"].includes(argv[1] ?? ""));
    expect(touching).toEqual([
      ["zfs", "hold", "notlost", `tank/data@${OTHER}`],
      ["zfs", "release", "notlost", `tank/data@${OTHER}`],
      ["zfs", "destroy", "-nvp", `tank@${SNAPSHOT}`],
      ["zfs", "destroy", "-nvp", `tank/data@${OTHER}`],
      ["zfs", "destroy", "-nvp", `tank/vm@${SNAPSHOT}`],
      ["zfs", "destroy", "-nvp", `tank@${SNAPSHOT}`],
      ["zfs", "destroy", "-nvp", `tank/data@${OTHER}`],
      ["zfs", "destroy", "-nvp", `tank/vm@${SNAPSHOT}`],
      ["zfs", "destroy", `tank@${SNAPSHOT}`],
      ["zfs", "destroy", `tank/data@${OTHER}`],
      ["zfs", "destroy", `tank/vm@${SNAPSHOT}`],
    ]);
    for (const argv of touching) {
      expect(argv).not.toContain("-r");
      expect(argv).not.toContain("-R");
    }
  });

  it("snapshots recursively below the dataset", async () => {
    await handlers()["zfs.snapshot"]({ dataset: "tank/data", name: SNAPSHOT }, call);
    expect(runner.mutations).toEqual([["zfs", "snapshot", "-r", `tank/data@${SNAPSHOT}`]]);
  });

  it("runs no command that changes anything for a dataset of an unknown pool", async () => {
    // Started one at a time, so each rejection is caught before the next operation runs.
    const operations = [
      () => handlers()["zfs.hold"]({ dataset: "stranger/data", name: SNAPSHOT }, call),
      () => handlers()["zfs.release"]({ dataset: "stranger/data", name: SNAPSHOT }, call),
      () => handlers()["zfs.snapshot"]({ dataset: "stranger/data", name: SNAPSHOT }, call),
      () => handlers()["zfs.destroySnapshots"]({ targets: [{ dataset: "stranger/data", name: SNAPSHOT }], dryRun: false }, call),
    ];
    for (const operation of operations) expect(await codeOf(operation())).toBe("NotAllowed");
    expect(runner.mutations).toEqual([]);
  });

  it("runs no command that changes anything for a dataset of a system pool", async () => {
    setUpReal({ protectedPools: ["tank"] });
    expect(await codeOf(handlers()["zfs.hold"]({ dataset: "tank/data", name: SNAPSHOT }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["zfs.destroySnapshots"]({ targets: [{ dataset: "tank", name: SNAPSHOT }], dryRun: false }, call))).toBe(
      "NotAllowed",
    );
    expect(runner.argvs).toEqual([]);
  });

  it("runs no command that changes anything for a dataset its pool does not list", async () => {
    expect(await codeOf(handlers()["zfs.hold"]({ dataset: "tank/ghost", name: SNAPSHOT }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["zfs.release"]({ dataset: "tank/ghost", name: SNAPSHOT }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["zfs.snapshot"]({ dataset: "tank/ghost", name: SNAPSHOT }, call))).toBe("NotFound");
    const targets = [
      { dataset: "tank", name: SNAPSHOT },
      { dataset: "tank/ghost", name: SNAPSHOT },
    ];
    expect(await codeOf(handlers()["zfs.destroySnapshots"]({ targets, dryRun: false }, call))).toBe("NotFound");
    expect(runner.mutations).toEqual([]);
  });
});
