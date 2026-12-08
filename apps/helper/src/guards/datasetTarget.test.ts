import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BlockTreeSeed } from "../testing/blockTree.ts";
import { readOnlyRefusal, reopenReadOnly } from "../testing/context.ts";
import { createDatasetHost, refusalOf, TANK_GUID, type DatasetHostOptions } from "../testing/datasetHost.ts";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-dataset-target-"));
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function guardWith(options: DatasetHostOptions = {}) {
  const { host, root } = createDatasetHost(directory, options);
  return { guard: host.context.datasetTargets, host, root };
}

const zfsMount = (source: string, mountPoint: string): NonNullable<BlockTreeSeed["mounts"]>[number] => ({
  majorMinor: "0:50",
  mountPoint,
  source,
  fileSystemType: "zfs",
});

/** Each dataset of `tank/data` and a snapshot at its own mountpoint, and another dataset bind-mounted elsewhere. */
const ownMounts = (root: string) => ({
  mounts: [
    zfsMount("tank/data", join(root, "tank/data")),
    zfsMount("tank/data/child", join(root, "tank/data/child")),
    zfsMount("tank/data/child@s1", join(root, "tank/data/child/.zfs/snapshot/s1")),
    // Another dataset's bind mount isn't this target's business.
    zfsMount("tank/other", "/srv/elsewhere"),
  ],
});

describe("datasetTarget", () => {
  it("refuses a dataset of a pool imported read-only (pool-read-only)", async () => {
    const { guard, host } = guardWith();
    await reopenReadOnly(host.fakes, "tank");
    await expect(guard.datasetTarget("tank/data")).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(guard.zvolTarget("tank/data/vm")).rejects.toMatchObject(readOnlyRefusal("tank"));
  });

  it("answers a known dataset with its pool and the pool's datasets", async () => {
    const { guard } = guardWith();
    const target = await guard.datasetTarget("tank/data");
    expect(target.pool.guid).toBe(TANK_GUID);
    expect(target.dataset.name).toBe("tank/data");
    expect(target.datasets.map((dataset) => dataset.name)).toContain("tank/data/vm");
  });

  it("refuses a system pool before anything else", async () => {
    expect(await refusalOf(guardWith({ protectedPools: ["tank"] }).guard.datasetTarget("tank/data"))).toBe("NotAllowed");
  });

  it("refuses a pool that isn't a known disk's", async () => {
    const { guard, host } = guardWith();
    host.fakes.zfsHost.addPool({ name: "stranger", guid: "999", imported: true, datasets: [{ name: "data" }] });
    expect(await refusalOf(guard.datasetTarget("stranger/data"))).toBe("NotAllowed");
  });

  it("refuses a dataset the pool doesn't list", async () => {
    expect(await refusalOf(guardWith().guard.datasetTarget("tank/ghost"))).toBe("NotFound");
  });

  it("refuses the pool's root dataset", async () => {
    expect(await refusalOf(guardWith().guard.datasetTarget("tank"))).toBe("NotAllowed/root-dataset");
  });

  it("is Busy while a run or a file stream uses the pool, and free once it ends", async () => {
    const { guard, host } = guardWith();
    const end = host.context.poolUse.begin("tank", "files");
    expect(await refusalOf(guard.datasetTarget("tank/data"))).toBe("Busy");
    end();
    expect(await refusalOf(guard.datasetTarget("tank/data"))).toBe("none");
  });

  it("allows each dataset and snapshot mounted at its own mountpoint", async () => {
    expect(await refusalOf(guardWith({ tree: ownMounts }).guard.datasetTarget("tank/data"))).toBe("none");
  });

  it("refuses the target or anything below it mounted elsewhere, as by a bind mount", async () => {
    expect(await refusalOf(guardWith({ tree: { mounts: [zfsMount("tank/data", "/srv/share")] } }).guard.datasetTarget("tank/data"))).toBe(
      "NotAllowed/target-in-use",
    );
    expect(
      await refusalOf(guardWith({ tree: { mounts: [zfsMount("tank/data/child", "/srv/share")] } }).guard.datasetTarget("tank/data")),
    ).toBe("NotAllowed/target-in-use");
  });

  it("refuses a snapshot below it mounted elsewhere", async () => {
    const mounts = [zfsMount("tank/data/child@s1", "/mnt/old")];
    expect(await refusalOf(guardWith({ tree: { mounts } }).guard.datasetTarget("tank/data"))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a zvol below it with holders", async () => {
    const zvols = [{ zvol: "tank/data/vm", device: { name: "zd0", majorMinor: "230:0", holders: ["dm-0"] } }];
    const { guard } = guardWith({ tree: { zvols } });
    expect(await refusalOf(guard.datasetTarget("tank/data"))).toBe("NotAllowed/target-in-use");
    expect(await refusalOf(guard.datasetTarget("tank/data/vm"))).toBe("NotAllowed/target-in-use");
    expect(await refusalOf(guard.datasetTarget("tank/other"))).toBe("none");
  });

  it("refuses a zvol below it with a partition mounted", async () => {
    const zvols = [
      { zvol: "tank/data/vm", device: { name: "zd0", majorMinor: "230:0", partitions: [{ name: "zd0p1", majorMinor: "230:1" }] } },
    ];
    const mounts = [{ majorMinor: "230:1", mountPoint: "/mnt/vm", source: "/dev/zd0p1" }];
    expect(await refusalOf(guardWith({ tree: { zvols, mounts } }).guard.datasetTarget("tank/data"))).toBe("NotAllowed/target-in-use");
  });

  it("allows a zvol that is not in use, or has no device", async () => {
    const zvols = [{ zvol: "tank/data/vm", device: { name: "zd0", majorMinor: "230:0" } }];
    expect(await refusalOf(guardWith({ tree: { zvols } }).guard.datasetTarget("tank/data"))).toBe("none");
    expect(await refusalOf(guardWith().guard.datasetTarget("tank/data"))).toBe("none");
  });
});

describe("refuseOccupiedFolder", () => {
  it("allows a missing folder and an empty one", async () => {
    const { guard, root } = guardWith();
    await expect(guard.refuseOccupiedFolder(join(root, "tank/new"))).resolves.toBeUndefined();
    mkdirSync(join(root, "tank/new"), { recursive: true });
    await expect(guard.refuseOccupiedFolder(join(root, "tank/new"))).resolves.toBeUndefined();
  });

  it("refuses a folder with files, naming it", async () => {
    const { guard, root } = guardWith();
    const folder = join(root, "tank/new");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "keep.txt"), "x");
    await expect(guard.refuseOccupiedFolder(folder)).rejects.toMatchObject({
      code: "NotAllowed",
      reason: "folder-not-empty",
      message: `A folder with files is already there: ${folder}`,
    });
  });

  it("refuses a file where the folder would be", async () => {
    const { guard, root } = guardWith();
    mkdirSync(join(root, "tank"), { recursive: true });
    writeFileSync(join(root, "tank/new"), "x");
    expect(await refusalOf(guard.refuseOccupiedFolder(join(root, "tank/new")))).toBe("NotAllowed/folder-not-empty");
  });

  it("refuses a mount point", async () => {
    const folder = join(directory, "busy");
    const { guard } = guardWith({ tree: { mounts: [{ majorMinor: "8:17", mountPoint: folder, source: "/dev/sdb1" }] } });
    expect(await refusalOf(guard.refuseOccupiedFolder(folder))).toBe("NotAllowed/target-in-use");
  });
});
