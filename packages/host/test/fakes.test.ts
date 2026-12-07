import { describe, expect, it } from "vitest";
import { UsbDeviceAbsent } from "../src/errors.ts";
import { FakeRsyncPort } from "../src/fakes/rsync.ts";
import { FakeSmbPort } from "../src/fakes/smb.ts";
import { FakeUsbPort } from "../src/fakes/usb.ts";
import { FakeZfsPort } from "../src/fakes/zfs.ts";
import type { RsyncEvent } from "../src/ports/rsync.ts";

describe("FakeRsyncPort", () => {
  const request = { source: "/src", destination: "/dst", mirror: false, excludes: [], dryRun: false };

  async function drain(port: FakeRsyncPort, overrides = {}) {
    const run = port.start({ ...request, ...overrides });
    const events: RsyncEvent[] = [];
    for await (const event of run.events) events.push(event);
    return { events, result: await run.result };
  }

  it("emits a copied line and a progress event per file, ending at 100%", async () => {
    const port = new FakeRsyncPort();
    port.setTree("/src", { "a.txt": 10, "b.txt": 30 });
    const { events } = await drain(port);
    expect(events.filter((event) => event.type === "progress")).toEqual([
      { type: "progress", bytes: 10, percent: 25, bytesPerSecond: 0 },
      { type: "progress", bytes: 40, percent: 100, bytesPerSecond: 0 },
    ]);
  });

  it("ends with the scripted exit code and error lines, and changes nothing", async () => {
    const port = new FakeRsyncPort();
    port.setTree("/src", { "a.txt": 10 });
    port.failNext({ exitCode: 23, errors: ["rsync: some files vanished"] });
    const { events, result } = await drain(port);
    expect(result.exitCode).toBe(23);
    expect(events).toEqual([{ type: "log", kind: "error", text: "rsync: some files vanished" }]);
    expect(port.tree("/dst")).toBeUndefined();
  });

  it("matches excludes by component, by anchored path and by directory", async () => {
    const port = new FakeRsyncPort();
    port.setTree("/src", { "a.tmp": 1, "keep.txt": 1, "cache/x": 1, "deep/cache/y": 1, "root-only/z": 1, "other/root-only/z": 1 });
    await drain(port, { excludes: ["*.tmp", "cache", "/root-only"] });
    expect(Object.keys(port.tree("/dst") ?? {}).toSorted()).toEqual(["keep.txt", "other/root-only/z"]);
  });
});

describe("failure injection", () => {
  it("makes the next call of an operation fail, once", async () => {
    const usb = new FakeUsbPort();
    usb.failures.failNext("listDisks", new UsbDeviceAbsent("2-1"));
    await expect(usb.listDisks()).rejects.toBeInstanceOf(UsbDeviceAbsent);
    await expect(usb.listDisks()).resolves.toEqual([]);
  });

  it("works on the other fakes", async () => {
    const zfs = new FakeZfsPort();
    zfs.failures.failNext("version", new Error("zfs is missing"));
    await expect(zfs.version()).rejects.toThrow("zfs is missing");
    const smb = new FakeSmbPort();
    smb.failures.failNext("mount", new Error("network down"));
    await expect(smb.mount({ unc: "//a/b", mountPoint: "/m", username: "u", password: "p" })).rejects.toThrow("network down");
  });
});

describe("FakeUsbPort and FakeZfsPort block devices", () => {
  it("shows block devices, model and size only while a USB disk is bound", async () => {
    const usb = new FakeUsbPort();
    usb.addDevice({ busId: "2-1", vendor: "a", product: "b", bound: true, model: "M", sizeBytes: 512 });
    usb.addDevice({ busId: "2-2", vendor: "a", product: "c", blockDevices: ["sdx", "sdy"] });
    expect(await usb.listDisks()).toMatchObject([
      { busId: "2-1", blockDevices: ["sdb"], model: "M", sizeBytes: 512 },
      { busId: "2-2", blockDevices: [], model: null, sizeBytes: null },
    ]);
    await usb.bind("2-2");
    expect((await usb.listDisks())[1]).toMatchObject({ blockDevices: ["sdx", "sdy"], model: "Fake Disk" });
  });

  it("lists the devices a pool was seeded with, imported or not", async () => {
    const zfs = new FakeZfsPort();
    zfs.addPool({ name: "a", devices: ["sdb"] });
    zfs.addPool({ name: "b", imported: true, devices: ["sdc", "sdd"] });
    expect(await zfs.listImportablePools()).toEqual([expect.objectContaining({ name: "a", devices: ["sdb"] })]);
    expect(await zfs.listImportedPools()).toEqual([expect.objectContaining({ name: "b", devices: ["sdc", "sdd"] })]);
  });
});

describe("FakeZfsPort", () => {
  it("mirrors ZFS: a held snapshot is busy, and clones are named in the failure", async () => {
    const zfs = new FakeZfsPort();
    const guid = zfs.addPool({ name: "tank", datasets: [{ name: "data" }] });
    await zfs.importPool(guid);
    zfs.addSnapshot({ dataset: "tank/data", name: "someone", holds: ["theirs"], usedBytes: 5 });
    zfs.addSnapshot({ dataset: "tank/data", name: "origin" });
    zfs.addClone("tank/data@origin", "tank/copy");
    const { results } = await zfs.destroySnapshots("tank", ["someone", "origin"], { dryRun: false });
    expect(results.map((result) => result.reason)).toEqual(["busy", "dependent-clones"]);
    expect(await zfs.listHolds("tank", "someone")).toEqual([expect.objectContaining({ tag: "theirs" })]);
    expect(await zfs.listSnapshots("tank")).toHaveLength(2);
  });

  it("totals a dry run as the used bytes of every dataset of the names that passed", async () => {
    const zfs = new FakeZfsPort();
    await zfs.importPool(zfs.addPool({ name: "tank", datasets: [{ name: "data" }] }));
    zfs.addSnapshot({ dataset: "tank", name: "a", usedBytes: 1 });
    zfs.addSnapshot({ dataset: "tank/data", name: "a", usedBytes: 10 });
    zfs.addSnapshot({ dataset: "tank/data", name: "b", usedBytes: 100 });
    const outcome = await zfs.destroySnapshots("tank", ["a", "missing", "b"], { dryRun: true });
    expect(outcome.results.map((result) => result.reclaimBytes)).toEqual([11, 0, 100]);
    expect(outcome.totalReclaimBytes).toBe(111);
    expect((await zfs.destroySnapshots("tank", ["missing"], { dryRun: true })).totalReclaimBytes).toBeNull();
    expect((await zfs.destroySnapshots("tank", ["a"], { dryRun: false })).totalReclaimBytes).toBeNull();
  });

  it("keeps a pool listed as held elsewhere until a forced import", async () => {
    const zfs = new FakeZfsPort();
    const guid = zfs.addPool({ name: "tank", heldElsewhere: true });
    await expect(zfs.importPool(guid)).rejects.toMatchObject({ name: "PoolInUseElsewhere" });
    expect(await zfs.listImportablePools()).toEqual([expect.objectContaining({ heldElsewhere: true })]);
    await zfs.importPool(guid, { force: true });
    expect(await zfs.listImportedPools()).toHaveLength(1);
  });

  it("does not mount a canmount=noauto dataset on import", async () => {
    const zfs = new FakeZfsPort();
    await zfs.importPool(zfs.addPool({ name: "tank", datasets: [{ name: "cold", canMount: "noauto" }] }));
    expect((await zfs.listDatasets("tank")).map((dataset) => [dataset.name, dataset.mounted])).toEqual([
      ["tank", true],
      ["tank/cold", false],
    ]);
  });
});
