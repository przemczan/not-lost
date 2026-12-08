import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperOperations, type DatasetPropertyChanges, type NewDatasetProperties } from "@notlost/contracts";
import { InvalidDatasetProperty, ZfsOperationFailed } from "@notlost/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toHelperFailure } from "../failure.ts";
import { createDatasetHost, refusalOf, type DatasetHost, type DatasetHostOptions } from "../testing/datasetHost.ts";
import { datasetHandlers } from "./dataset.ts";

const call = { signal: new AbortController().signal };

let directory: string;
let setup: DatasetHost;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-properties-"));
  setup = createDatasetHost(directory);
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function rebuild(options: DatasetHostOptions): void {
  setup = createDatasetHost(directory, options);
}

const handlers = () => datasetHandlers(setup.host.context);
const fakes = () => setup.host.fakes;
const getProperties = (dataset: string) => handlers()["dataset.getProperties"]({ dataset }, call);
const create = (dataset: string, properties: NewDatasetProperties) => handlers()["dataset.create"]({ dataset, properties }, call);
const setProperties = (dataset: string, changes: DatasetPropertyChanges) => handlers()["dataset.setProperties"]({ dataset, changes }, call);

/** The refusal as `code/reason:property`, so each test shows the field the server would mark. */
async function refusalWithProperty(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    const failure = toHelperFailure(error);
    return `${failure.code}/${failure.reason ?? ""}:${failure.property ?? ""}`;
  }
  return "none";
}

async function mountpointOf(dataset: string): Promise<string | null | undefined> {
  return (await fakes().fileSystem.listDatasets("tank")).find((candidate) => candidate.name === dataset)?.mountpoint;
}

/** A path below the `/srv` of a host whose mountpoints' root is `root`, for a block tree built before the host. */
const srvOf = (root: string, path: string) => join(root, "..", "srv", path);

/** A folder below `/srv` holding a file. */
function folderWithFiles(...parts: string[]): string {
  const folder = join(setup.srv, ...parts);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "a.txt"), "x");
  return folder;
}

/** What ZFS answers for a quota below what the dataset uses. */
const quotaTooSmall = () => new ZfsOperationFailed("unknown", "cannot set property for 'tank/data': size is less than current used");

describe("dataset.getProperties", () => {
  it("answers a dataset's properties with their sources, and the algorithms offered", async () => {
    const result = await getProperties("tank/data");
    expect(helperOperations["dataset.getProperties"].result.safeParse(result).success).toBe(true);
    expect(result.properties.mountpoint).toEqual({
      value: join(setup.root, "tank/data"),
      source: "inherited",
      inheritedFrom: "tank",
      valueIfInherited: join(setup.root, "tank/data"),
    });
    expect(result.compressionAlgorithms).toEqual([...fakes().fileSystem.compressionAlgorithms()]);
  });

  it("answers a zvol's two properties", async () => {
    expect(Object.keys((await getProperties("tank/data/vm")).properties).toSorted()).toEqual(["compression", "readOnly"]);
  });

  it("answers the root dataset's", async () => {
    expect((await getProperties("tank")).properties.mountpoint).toMatchObject({ value: join(setup.root, "tank"), source: "local" });
  });

  it("refuses an unknown pool, a pool that isn't imported, an unlisted dataset and a system pool", async () => {
    fakes().zfsHost.addPool({ name: "stranger", guid: "999", imported: true, datasets: [{ name: "a" }] });
    expect(await refusalOf(getProperties("stranger/a"))).toBe("NotAllowed");
    expect(await refusalOf(getProperties("ghost/a"))).toBe("NotFound");
    expect(await refusalOf(getProperties("tank/ghost"))).toBe("NotFound");
    rebuild({ protectedPools: ["tank"] });
    expect(await refusalOf(getProperties("tank/data"))).toBe("NotAllowed");
  });
});

describe("dataset.setProperties", () => {
  it("sets values and inherits them again", async () => {
    const result = await setProperties("tank/data", { compression: "zstd", quotaBytes: 1024, readOnly: true, accessTime: false });
    expect(helperOperations["dataset.setProperties"].result.safeParse(result).success).toBe(true);
    const set = (await getProperties("tank/data")).properties;
    expect(set.compression).toMatchObject({ value: "zstd", source: "local" });
    expect(set.quotaBytes).toMatchObject({ value: 1024, source: "local" });

    await setProperties("tank/data", { compression: "inherit", quotaBytes: "inherit" });
    const inherited = (await getProperties("tank/data")).properties;
    expect(inherited.compression).toMatchObject({ value: "off", source: "default" });
    expect(inherited.quotaBytes).toMatchObject({ value: null, source: "default" });
    expect(inherited.readOnly).toMatchObject({ value: true, source: "local" });
  });

  it("moves a dataset and the filesystems that inherit its mountpoint, and back", async () => {
    await setProperties("tank/data", { mountpoint: join(setup.srv, "data") });
    expect(await mountpointOf("tank/data/child")).toBe(join(setup.srv, "data/child"));
    await setProperties("tank/data", { mountpoint: "inherit" });
    expect(await mountpointOf("tank/data/child")).toBe(join(setup.root, "tank/data/child"));
  });

  it("sets a compression, a zvol's included, from the algorithms offered", async () => {
    expect(await refusalOf(setProperties("tank/data/vm", { compression: "lz4", readOnly: true }))).toBe("none");
  });

  it("refuses an unknown pool, an unlisted dataset and a system pool", async () => {
    fakes().zfsHost.addPool({ name: "stranger", guid: "999", imported: true, datasets: [{ name: "a" }] });
    expect(await refusalOf(setProperties("stranger/a", { readOnly: true }))).toBe("NotAllowed");
    expect(await refusalOf(setProperties("tank/ghost", { readOnly: true }))).toBe("NotFound");
    rebuild({ protectedPools: ["tank"] });
    expect(await refusalOf(setProperties("tank/data", { readOnly: true }))).toBe("NotAllowed");
  });

  it("refuses a zvol's quota and mountpoint, naming the property, before changing anything", async () => {
    expect(await refusalWithProperty(setProperties("tank/data/vm", { compression: "lz4", quotaBytes: 1024 }))).toBe(
      "NotAllowed/property-not-applicable:quotaBytes",
    );
    expect(await refusalWithProperty(setProperties("tank/data/vm", { mountpoint: join(setup.srv, "vm") }))).toBe(
      "NotAllowed/property-not-applicable:mountpoint",
    );
    expect((await getProperties("tank/data/vm")).properties.compression.source).not.toBe("local");
  });

  it("refuses an algorithm that isn't offered", async () => {
    expect(await refusalWithProperty(setProperties("tank/data", { compression: "gzip-9" }))).toBe(
      "NotAllowed/property-not-applicable:compression",
    );
  });

  it("never sends legacy: the schema refuses it, and the handler before the port", async () => {
    const parsed = helperOperations["dataset.setProperties"].arguments.safeParse({
      dataset: "tank/data",
      changes: { mountpoint: "legacy" },
    });
    expect(parsed.success).toBe(false);
    const port = vi.spyOn(fakes().fileSystem, "setProperties");
    expect(await refusalWithProperty(setProperties("tank/data", { mountpoint: "legacy" }))).toBe(
      "NotAllowed/mountpoint-not-allowed:mountpoint",
    );
    expect(port).not.toHaveBeenCalled();
  });

  it("refuses a path with a .. part in the schema", async () => {
    const changes = { mountpoint: `${setup.srv}/../etc` };
    expect(helperOperations["dataset.setProperties"].arguments.safeParse({ dataset: "tank/data", changes }).success).toBe(false);
  });

  it("refuses a path outside the pool's folder, /mnt, /media and /srv", async () => {
    for (const path of ["/etc/data", setup.srv, join(setup.root, "tank-other"), join(setup.root, "data")]) {
      expect(await refusalWithProperty(setProperties("tank/data", { mountpoint: path }))).toBe(
        "NotAllowed/mountpoint-not-allowed:mountpoint",
      );
    }
    expect(await mountpointOf("tank/data")).toBe(join(setup.root, "tank/data"));
  });

  it("allows the pool's own folder and a path below it", async () => {
    expect(await refusalOf(setProperties("tank/other", { mountpoint: join(setup.root, "tank/elsewhere") }))).toBe("none");
  });

  it("refuses a path that is already a mount point", async () => {
    rebuild({ tree: (root) => ({ mounts: [{ majorMinor: "8:17", mountPoint: srvOf(root, "busy"), source: "/dev/sdb1" }] }) });
    expect(await refusalWithProperty(setProperties("tank/data", { mountpoint: join(setup.srv, "busy") }))).toBe(
      "NotAllowed/target-in-use:mountpoint",
    );
  });

  it("refuses a folder with files, naming it", async () => {
    const folder = folderWithFiles("full");
    await expect(setProperties("tank/data", { mountpoint: folder })).rejects.toMatchObject({
      code: "NotAllowed",
      reason: "folder-not-empty",
      property: "mountpoint",
      message: `A folder with files is already there: ${folder}`,
    });
  });

  it("refuses a move that puts a filesystem inheriting the mountpoint onto a folder with files", async () => {
    // The child's folder makes the dataset's own folder hold files too, which is told first.
    folderWithFiles("moved", "child");
    await expect(setProperties("tank/data", { mountpoint: join(setup.srv, "moved") })).rejects.toMatchObject({
      reason: "folder-not-empty",
      message: `A folder with files is already there: ${join(setup.srv, "moved")}`,
    });
    expect(await mountpointOf("tank/data")).toBe(join(setup.root, "tank/data"));
  });

  it("refuses a move that puts a filesystem inheriting the mountpoint onto a mount point", async () => {
    rebuild({ tree: (root) => ({ mounts: [{ majorMinor: "8:17", mountPoint: srvOf(root, "moved/child"), source: "/dev/sdb1" }] }) });
    await expect(setProperties("tank/data", { mountpoint: join(setup.srv, "moved") })).rejects.toMatchObject({
      reason: "target-in-use",
      message: `Something is already mounted at ${join(setup.srv, "moved/child")}.`,
    });
  });

  it("leaves out a child with its own mountpoint, which doesn't move", async () => {
    rebuild({ tree: (root) => ({ mounts: [{ majorMinor: "8:17", mountPoint: srvOf(root, "moved/child"), source: "/dev/sdb1" }] }) });
    await setProperties("tank/data/child", { mountpoint: join(setup.srv, "own") });
    expect(await refusalOf(setProperties("tank/data", { mountpoint: join(setup.srv, "moved") }))).toBe("none");
    expect(await mountpointOf("tank/data/child")).toBe(join(setup.srv, "own"));
  });

  it("doesn't refuse a dataset for being mounted where it already is", async () => {
    rebuild({
      tree: (root) => ({
        mounts: [{ majorMinor: "0:50", mountPoint: join(root, "tank/data"), source: "tank/data", fileSystemType: "zfs" }],
      }),
    });
    expect(await refusalOf(setProperties("tank/data", { mountpoint: join(setup.root, "tank/data") }))).toBe("none");
  });

  it("refuses a move while something in the tree is mounted elsewhere", async () => {
    rebuild({ tree: { mounts: [{ majorMinor: "0:50", mountPoint: "/somewhere", source: "tank/data/child", fileSystemType: "zfs" }] } });
    expect(await refusalOf(setProperties("tank/data", { mountpoint: join(setup.srv, "data") }))).toBe("NotAllowed/target-in-use");
  });

  it("refuses none on the root dataset, and allows inheriting it, which is the pool's folder", async () => {
    expect(await refusalWithProperty(setProperties("tank", { mountpoint: null }))).toBe("NotAllowed/root-mountpoint:mountpoint");
    await setProperties("tank", { mountpoint: join(setup.srv, "tank") });
    expect(await mountpointOf("tank/data")).toBe(join(setup.srv, "tank/data"));
    expect(await refusalOf(setProperties("tank", { mountpoint: "inherit" }))).toBe("none");
  });

  it("allows none below the root", async () => {
    await setProperties("tank/data", { mountpoint: null });
    expect(await mountpointOf("tank/data/child")).toBeNull();
  });

  it("is Busy for a mountpoint or read-only change while the pool is used, and allows the others", async () => {
    setup.host.context.poolUse.begin("tank", "rsync");
    expect(await refusalOf(setProperties("tank/data", { mountpoint: join(setup.srv, "data") }))).toBe("Busy");
    expect(await refusalOf(setProperties("tank/data", { readOnly: true }))).toBe("Busy");
    expect(
      await refusalOf(setProperties("tank/data", { compression: "lz4", quotaBytes: 1024, reservationBytes: 512, accessTime: false })),
    ).toBe("none");
  });

  it("names the property a host failure of a single change is about, and none for several", async () => {
    fakes().fileSystem.failures.failNext("setProperties", quotaTooSmall());
    expect(await refusalWithProperty(setProperties("tank/data", { quotaBytes: 1024 }))).toBe("CommandFailed/:quotaBytes");
    fakes().fileSystem.failures.failNext("setProperties", quotaTooSmall());
    expect(await refusalWithProperty(setProperties("tank/data", { quotaBytes: 1024, accessTime: false }))).toBe("CommandFailed/:");
  });

  it("answers the port's own refusal of a property on its field", () => {
    const failure = toHelperFailure(new InvalidDatasetProperty("tank/data/vm", "quotaBytes", "doesn't apply to a zvol"));
    expect([failure.code, failure.reason, failure.property]).toEqual(["NotAllowed", "property-not-applicable", "quotaBytes"]);
  });
});

describe("dataset.create with properties", () => {
  it("sets the given properties, and checks the given mountpoint instead of the inherited folder", async () => {
    mkdirSync(join(setup.root, "tank/data/photos"), { recursive: true });
    writeFileSync(join(setup.root, "tank/data/photos/a.jpg"), "x");
    await create("tank/data/photos", { compression: "zstd", quotaBytes: 4096, mountpoint: join(setup.srv, "photos") });
    const { properties } = await getProperties("tank/data/photos");
    expect(properties.compression).toMatchObject({ value: "zstd", source: "local" });
    expect(properties.quotaBytes).toMatchObject({ value: 4096, source: "local" });
    expect(properties.mountpoint).toMatchObject({ value: join(setup.srv, "photos"), source: "local" });
  });

  it("refuses a mountpoint outside the roots, on a folder with files, or an algorithm not offered", async () => {
    expect(await refusalWithProperty(create("tank/data/photos", { mountpoint: "/etc/photos" }))).toBe(
      "NotAllowed/mountpoint-not-allowed:mountpoint",
    );
    expect(await refusalWithProperty(create("tank/data/photos", { mountpoint: folderWithFiles("full") }))).toBe(
      "NotAllowed/folder-not-empty:mountpoint",
    );
    expect(await refusalWithProperty(create("tank/data/photos", { compression: "gzip-9" }))).toBe(
      "NotAllowed/property-not-applicable:compression",
    );
    expect((await fakes().fileSystem.listDatasets("tank")).map((dataset) => dataset.name)).not.toContain("tank/data/photos");
  });
});
