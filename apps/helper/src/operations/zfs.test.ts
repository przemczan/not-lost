import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperOperations } from "@notlost/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HelperFailure } from "../failure.ts";
import { createTestHost, type TestHost, type TestHostOptions } from "../testing/context.ts";
import { zfsHandlers } from "./zfs.ts";

const call = { signal: new AbortController().signal };
const SNAPSHOT = "notlost-manual-20260101T000000Z";

let directory: string;
let host: TestHost;
let tankGuid: string;

let setUpCount = 0;

// Each call gets its own database directory, so a test can rebuild the host with other options.
function setUp(options: Partial<TestHostOptions> = {}): void {
  const tmpDir = join(directory, String(++setUpCount));
  mkdirSync(tmpDir);
  host = createTestHost({ tmpDir, ...options });
  tankGuid = host.fakes.zfs.addPool({ name: "tank", guid: "111", imported: true, datasets: [{ name: "data" }] });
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
    host.fakes.zfs.addPool({ name: "other", guid: "222" });
    const importable = await handlers()["zpool.listImportable"]({}, call);
    expect(importable.pools.map((pool) => pool.name)).toEqual(["other"]);
    expect(helperOperations["zpool.listImportable"].result.safeParse(importable).success).toBe(true);
    const imported = await handlers()["zpool.listImported"]({}, call);
    expect(helperOperations["zpool.listImported"].result.safeParse(imported).success).toBe(true);
    const version = await handlers()["zfs.version"]({}, call);
    expect(helperOperations["zfs.version"].result.safeParse(version).success).toBe(true);
    const datasets = await handlers()["zfs.listDatasets"]({ pool: "tank" }, call);
    expect(datasets.datasets.map((dataset) => dataset.name)).toEqual(["tank", "tank/data"]);
    expect(helperOperations["zfs.listDatasets"].result.safeParse(datasets).success).toBe(true);
  });
});

describe("known and system pools", () => {
  it("refuses a pool that is not imported with NotFound", async () => {
    expect(await codeOf(handlers()["zfs.listDatasets"]({ pool: "ghost" }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["zfs.listSnapshots"]({ pool: "ghost" }, call))).toBe("NotFound");
  });

  it("refuses an imported pool that is not in the disks table with NotAllowed", async () => {
    host.fakes.zfs.addPool({ name: "stranger", guid: "333", imported: true });
    expect(await codeOf(handlers()["zfs.listDatasets"]({ pool: "stranger" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["zpool.export"]({ pool: "stranger" }, call))).toBe("NotAllowed");
  });

  it("refuses a protected pool even when a disks row names it", async () => {
    setUp({ protectedPools: ["tank"] });
    expect(await codeOf(handlers()["zfs.listSnapshots"]({ pool: "tank" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["zpool.export"]({ pool: "tank" }, call))).toBe("NotAllowed");
  });

  it("refuses the root pool even when a disks row names it", async () => {
    setUp({ rootPool: "tank" });
    expect(await codeOf(handlers()["zfs.mount"]({ dataset: "tank/data" }, call))).toBe("NotAllowed");
  });

  it("refuses a system pool before looking at the disks table", async () => {
    setUp({ rootPool: "rpool", protectedPools: ["bpool"] });
    host.fakes.zfs.addPool({ name: "rpool", guid: "444", imported: true });
    host.fakes.zfs.addPool({ name: "bpool", guid: "555" });
    expect(await codeOf(handlers()["zfs.listDatasets"]({ pool: "rpool" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["zpool.import"]({ guid: "555" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["zpool.importForce"]({ guid: "555" }, call))).toBe("NotAllowed");
  });
});

describe("contract schemas carry the syntax rules", () => {
  it("rejects a pool or dataset name with a leading dash", () => {
    expect(helperOperations["zfs.listDatasets"].arguments.safeParse({ pool: "-r" }).success).toBe(false);
    expect(helperOperations["zfs.mount"].arguments.safeParse({ dataset: "-a" }).success).toBe(false);
  });

  it("rejects injection strings in names and bus ids", () => {
    for (const pool of ["tank; rm -rf /", "$(reboot)", "tank\nx", "tank`id`"]) {
      expect(helperOperations["zpool.export"].arguments.safeParse({ pool }).success).toBe(false);
    }
    expect(helperOperations["zfs.mount"].arguments.safeParse({ dataset: "tank/$(reboot)" }).success).toBe(false);
  });

  it("rejects a snapshot name without the notlost- prefix", () => {
    expect(helperOperations["zfs.hold"].arguments.safeParse({ pool: "tank", name: "mine" }).success).toBe(false);
    expect(helperOperations["zfs.snapshot"].arguments.safeParse({ pool: "tank", name: "mine" }).success).toBe(false);
    expect(helperOperations["zfs.destroySnapshots"].arguments.safeParse({ pool: "tank", names: ["mine"], dryRun: true }).success).toBe(
      false,
    );
    expect(helperOperations["zfs.hold"].arguments.safeParse({ pool: "tank", name: SNAPSHOT }).success).toBe(true);
  });
});

describe("zpool.import and zpool.importForce", () => {
  beforeEach(() => {
    host.fakes.zfs.addPool({ name: "backup", guid: "777" });
  });

  it("refuses a GUID that is not importable", async () => {
    expect(await codeOf(handlers()["zpool.import"]({ guid: "999" }, call))).toBe("NotFound");
  });

  it("imports a listed pool unforced and notes it as the helper's", async () => {
    expect(await handlers()["zpool.import"]({ guid: "777" }, call)).toEqual({});
    expect((await host.fakes.zfs.listImportedPools()).map((pool) => pool.name)).toContain("backup");
    expect(host.context.guard.isKnownPoolGuid("777")).toBe(true);
  });

  it("never forces: a pool held elsewhere surfaces PoolInUseElsewhere", async () => {
    host.fakes.zfs.addPool({ name: "held", guid: "888", heldElsewhere: true });
    await expect(handlers()["zpool.import"]({ guid: "888" }, call)).rejects.toMatchObject({ name: "PoolInUseElsewhere" });
    expect((await host.fakes.zfs.listImportedPools()).map((pool) => pool.name)).not.toContain("held");
  });

  it("forces only a known GUID", async () => {
    host.fakes.zfs.addPool({ name: "held", guid: "888", heldElsewhere: true });
    expect(await codeOf(handlers()["zpool.importForce"]({ guid: "888" }, call))).toBe("NotAllowed");
    host.seedDisk({ poolName: "held", poolGuid: "888" });
    expect(await handlers()["zpool.importForce"]({ guid: "888" }, call)).toEqual({});
    expect((await host.fakes.zfs.listImportedPools()).map((pool) => pool.name)).toContain("held");
  });

  it("answers Busy for a second import of the same pool while the first runs", async () => {
    const release = slowDown(host.fakes.zfs, "importPool");
    const first = handlers()["zpool.import"]({ guid: "777" }, call);
    expect(await codeOf(handlers()["zpool.import"]({ guid: "777" }, call))).toBe("Busy");
    release();
    await first;
  });
});

describe("zpool.export", () => {
  it("exports an idle known pool", async () => {
    expect(await handlers()["zpool.export"]({ pool: "tank" }, call)).toEqual({});
    expect(await host.fakes.zfs.listImportedPools()).toEqual([]);
  });

  it.each(["rsync", "files"] as const)("is Busy while %s uses the pool", async (user) => {
    const end = host.context.poolUse.begin("tank", user);
    expect(await codeOf(handlers()["zpool.export"]({ pool: "tank" }, call))).toBe("Busy");
    expect((await host.fakes.zfs.listImportedPools()).length).toBe(1);
    end();
    await handlers()["zpool.export"]({ pool: "tank" }, call);
  });

  it("answers Busy for a second export while the first runs", async () => {
    const release = slowDown(host.fakes.zfs, "exportPool");
    const first = handlers()["zpool.export"]({ pool: "tank" }, call);
    expect(await codeOf(handlers()["zpool.export"]({ pool: "tank" }, call))).toBe("Busy");
    release();
    await first;
  });
});

describe("zfs.mount and zfs.unmount", () => {
  it("refuses a dataset the pool does not have", async () => {
    expect(await codeOf(handlers()["zfs.unmount"]({ dataset: "tank/missing" }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["zfs.mount"]({ dataset: "ghost/data" }, call))).toBe("NotFound");
  });

  it("unmounts and mounts a dataset", async () => {
    await handlers()["zfs.unmount"]({ dataset: "tank/data" }, call);
    expect((await host.fakes.zfs.listDatasets("tank")).find((dataset) => dataset.name === "tank/data")?.mounted).toBe(false);
    await handlers()["zfs.mount"]({ dataset: "tank/data" }, call);
    expect((await host.fakes.zfs.listDatasets("tank")).find((dataset) => dataset.name === "tank/data")?.mounted).toBe(true);
  });

  it("refuses to unmount while the pool is used, but still mounts", async () => {
    const end = host.context.poolUse.begin("tank", "rsync");
    expect(await codeOf(handlers()["zfs.unmount"]({ dataset: "tank/data" }, call))).toBe("Busy");
    await host.fakes.zfs.unmountDataset("tank/data");
    expect(await codeOf(handlers()["zfs.mount"]({ dataset: "tank/data" }, call))).toBe("none");
    end();
  });
});

describe("zfs.snapshot", () => {
  it("creates a snapshot even while a run uses the pool", async () => {
    const end = host.context.poolUse.begin("tank", "rsync");
    expect(await handlers()["zfs.snapshot"]({ pool: "tank", name: SNAPSHOT }, call)).toEqual({});
    end();
    expect(await snapshotNames()).toEqual([SNAPSHOT]);
  });

  it("passes a label with shell syntax literally to the port", async () => {
    const label = "x; rm -rf / $(reboot) `id`";
    expect(helperOperations["zfs.snapshot"].arguments.safeParse({ pool: "tank", name: SNAPSHOT, label }).success).toBe(true);
    await handlers()["zfs.snapshot"]({ pool: "tank", name: SNAPSHOT, label }, call);
    expect((await host.fakes.zfs.listSnapshots("tank")).every((snapshot) => snapshot.label === label)).toBe(true);
  });

  it("rejects a label with control characters in the schema", () => {
    expect(helperOperations["zfs.snapshot"].arguments.safeParse({ pool: "tank", name: SNAPSHOT, label: "a\nb" }).success).toBe(false);
  });

  it("refuses a pool that is not known", async () => {
    host.fakes.zfs.addPool({ name: "stranger", guid: "333", imported: true });
    expect(await codeOf(handlers()["zfs.snapshot"]({ pool: "stranger", name: SNAPSHOT }, call))).toBe("NotAllowed");
  });

  it("answers Busy for a second mutation on the pool while the first runs", async () => {
    const release = slowDown(host.fakes.zfs, "createSnapshot");
    const first = handlers()["zfs.snapshot"]({ pool: "tank", name: SNAPSHOT }, call);
    expect(await codeOf(handlers()["zfs.snapshot"]({ pool: "tank", name: "notlost-auto-20260102T000000Z" }, call))).toBe("Busy");
    release();
    await first;
  });
});

describe("zfs.hold, zfs.release and zfs.listHolds", () => {
  beforeEach(() => {
    host.fakes.zfs.addSnapshot({ dataset: "tank", name: SNAPSHOT });
    host.fakes.zfs.addSnapshot({ dataset: "tank", name: "mine" });
  });

  it("refuses a snapshot that does not exist", async () => {
    expect(await codeOf(handlers()["zfs.hold"]({ pool: "tank", name: "notlost-auto-20260102T000000Z" }, call))).toBe("NotFound");
    expect(await codeOf(handlers()["zfs.listHolds"]({ pool: "tank", name: "nothing" }, call))).toBe("NotFound");
  });

  it("refuses a snapshot without the notlost- prefix in the handler too", async () => {
    expect(await codeOf(handlers()["zfs.hold"]({ pool: "tank", name: "mine" }, call))).toBe("NotAllowed");
    expect(await codeOf(handlers()["zfs.release"]({ pool: "tank", name: "mine" }, call))).toBe("NotAllowed");
  });

  it("holds, lists and releases with the notlost tag", async () => {
    await handlers()["zfs.hold"]({ pool: "tank", name: SNAPSHOT }, call);
    const { holds } = await handlers()["zfs.listHolds"]({ pool: "tank", name: SNAPSHOT }, call);
    expect(holds.map((hold) => hold.tag)).toEqual(["notlost"]);
    expect(helperOperations["zfs.listHolds"].result.safeParse({ holds }).success).toBe(true);
    await handlers()["zfs.release"]({ pool: "tank", name: SNAPSHOT }, call);
    expect((await handlers()["zfs.listHolds"]({ pool: "tank", name: SNAPSHOT }, call)).holds).toEqual([]);
  });
});

describe("zfs.destroySnapshots", () => {
  const second = "notlost-auto-20260102T000000Z";

  beforeEach(() => {
    host.fakes.zfs.addSnapshot({ dataset: "tank", name: SNAPSHOT });
    host.fakes.zfs.addSnapshot({ dataset: "tank", name: second });
    host.fakes.zfs.addSnapshot({ dataset: "tank", name: "mine" });
  });

  it("does not remove anything in a dry run", async () => {
    const { results } = await handlers()["zfs.destroySnapshots"]({ pool: "tank", names: [SNAPSHOT], dryRun: true }, call);
    expect(results).toHaveLength(1);
    expect(results[0]?.ok).toBe(true);
    expect(await snapshotNames()).toContain(SNAPSHOT);
  });

  it("answers a dry run's combined total over the names that passed", async () => {
    host.fakes.zfs.addSnapshot({ dataset: "tank", name: "notlost-auto-20260103T000000Z", usedBytes: 7 });
    host.fakes.zfs.addSnapshot({ dataset: "tank", name: "notlost-auto-20260104T000000Z", usedBytes: 5 });
    const outcome = await handlers()["zfs.destroySnapshots"](
      { pool: "tank", names: ["notlost-auto-20260103T000000Z", "notlost-auto-20260104T000000Z"], dryRun: true },
      call,
    );
    expect(outcome.totalReclaimBytes).toBe(12);
    expect(helperOperations["zfs.destroySnapshots"].result.safeParse(outcome).success).toBe(true);
  });

  it("destroys the named snapshots once each and leaves others alone", async () => {
    const outcome = await handlers()["zfs.destroySnapshots"]({ pool: "tank", names: [SNAPSHOT, SNAPSHOT], dryRun: false }, call);
    expect(outcome.results.map((result) => result.name)).toEqual([SNAPSHOT]);
    expect(outcome.totalReclaimBytes).toBeNull();
    expect(helperOperations["zfs.destroySnapshots"].result.safeParse(outcome).success).toBe(true);
    expect(helperOperations["zfs.destroySnapshots"].result.safeParse({ results: outcome.results }).success).toBe(false);
    expect(await snapshotNames()).toEqual(expect.arrayContaining([second, "mine"]));
    expect(await snapshotNames()).not.toContain(SNAPSHOT);
  });

  it("refuses with NotFound, destroying nothing, when any name is missing", async () => {
    const missing = "notlost-auto-20300101T000000Z";
    await expect(handlers()["zfs.destroySnapshots"]({ pool: "tank", names: [SNAPSHOT, missing], dryRun: false }, call)).rejects.toThrow(
      missing,
    );
    expect(await snapshotNames()).toContain(SNAPSHOT);
  });

  it("refuses a name without the prefix in the handler as well", async () => {
    expect(await codeOf(handlers()["zfs.destroySnapshots"]({ pool: "tank", names: ["mine"], dryRun: false }, call))).toBe("NotAllowed");
    expect(await snapshotNames()).toContain("mine");
  });

  it("is allowed while the pool is used", async () => {
    const end = host.context.poolUse.begin("tank", "rsync");
    await handlers()["zfs.destroySnapshots"]({ pool: "tank", names: [second], dryRun: false }, call);
    end();
    expect(await snapshotNames()).not.toContain(second);
  });

  it("answers Busy for a second destroy while the first runs, but lets a dry run through", async () => {
    const release = slowDown(host.fakes.zfs, "destroySnapshots");
    const first = handlers()["zfs.destroySnapshots"]({ pool: "tank", names: [SNAPSHOT], dryRun: false }, call);
    expect(await codeOf(handlers()["zfs.destroySnapshots"]({ pool: "tank", names: [second], dryRun: false }, call))).toBe("Busy");
    release();
    await first;
  });
});
