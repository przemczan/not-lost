import { describe, expect, it } from "vitest";
import { CommandFailed, DiskPreparationFailed, InvalidBlockDevice, UsbDeviceAbsent } from "../src/errors.ts";
import { FakeRsyncPort } from "../src/fakes/rsync.ts";
import { FakeSmartPort, healthySmartReport } from "../src/fakes/smart.ts";
import { FakeSmbPort } from "../src/fakes/smb.ts";
import { FakeUsbPort } from "../src/fakes/usb.ts";
import { FakeDiskPreparation } from "../src/fakes/diskPreparation.ts";
import { FakeZfsHost } from "../src/fakes/zfsHost.ts";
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
    const { zfs } = new FakeZfsHost();
    zfs.failures.failNext("version", new Error("zfs is missing"));
    await expect(zfs.version()).rejects.toThrow("zfs is missing");
    const smb = new FakeSmbPort();
    smb.failures.failNext("mount", new Error("network down"));
    await expect(smb.mount({ unc: "//a/b", mountPoint: "/m", username: "u", password: "p" })).rejects.toThrow("network down");
  });
});

describe("FakeUsbPort and FakeFileSystem block devices", () => {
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

  it("records each spin-down, and fails one when told to", async () => {
    const usb = new FakeUsbPort();
    usb.failures.failNext("spinDown", new CommandFailed(["hdparm", "-y", "/dev/sdb"], 5, "bad sense data"));
    await expect(usb.spinDown("sdb")).rejects.toBeInstanceOf(CommandFailed);
    await usb.spinDown("sdc");
    expect(usb.spunDown).toEqual(["sdc"]);
  });

  it("lists the devices a pool was seeded with, imported or not", async () => {
    const host = new FakeZfsHost();
    host.addPool({ name: "a", devices: ["sdb"] });
    host.addPool({ name: "b", imported: true, devices: ["sdc", "sdd"] });
    expect(await host.fileSystem.listImportablePools()).toEqual([expect.objectContaining({ name: "a", devices: ["sdb"] })]);
    expect(await host.fileSystem.listImportedPools()).toEqual([expect.objectContaining({ name: "b", devices: ["sdc", "sdd"] })]);
  });
});

describe("FakeZfsHost", () => {
  it("mirrors ZFS: a held snapshot is busy, and clones are named in the failure", async () => {
    const host = new FakeZfsHost();
    const { fileSystem, zfs } = host;
    const guid = host.addPool({ name: "tank", datasets: [{ name: "data" }] });
    await fileSystem.importPool(guid);
    host.addSnapshot({ dataset: "tank/data", name: "someone", holds: ["theirs"], usedBytes: 5 });
    host.addSnapshot({ dataset: "tank/data", name: "origin" });
    host.addClone("tank/data@origin", "tank/copy");
    const targets = [
      { dataset: "tank/data", name: "someone" },
      { dataset: "tank/data", name: "origin" },
    ];
    const { results } = await zfs.destroySnapshots(targets, { dryRun: false });
    expect(results.map((result) => result.reason)).toEqual(["busy", "dependent-clones"]);
    expect(await zfs.listHolds("tank/data", "someone")).toEqual([expect.objectContaining({ tag: "theirs" })]);
    expect(await zfs.listSnapshots("tank")).toHaveLength(2);
  });

  it("totals a dry run as the used bytes of the targets that passed", async () => {
    const host = new FakeZfsHost();
    const { fileSystem, zfs } = host;
    await fileSystem.importPool(host.addPool({ name: "tank", datasets: [{ name: "data" }] }));
    host.addSnapshot({ dataset: "tank", name: "a", usedBytes: 1 });
    host.addSnapshot({ dataset: "tank/data", name: "a", usedBytes: 10 });
    host.addSnapshot({ dataset: "tank/data", name: "b", usedBytes: 100 });
    const targets = [
      { dataset: "tank", name: "a" },
      { dataset: "tank", name: "b" },
      { dataset: "tank/data", name: "b" },
    ];
    const outcome = await zfs.destroySnapshots(targets, { dryRun: true });
    expect(outcome.results.map((result) => result.reclaimBytes)).toEqual([1, 0, 100]);
    expect(outcome.totalReclaimBytes).toBe(101);
    expect((await zfs.destroySnapshots([{ dataset: "tank", name: "b" }], { dryRun: true })).totalReclaimBytes).toBeNull();
    expect((await zfs.destroySnapshots([{ dataset: "tank", name: "a" }], { dryRun: false })).totalReclaimBytes).toBeNull();
    expect((await zfs.listSnapshots("tank")).map((snapshot) => snapshot.fullName)).toEqual(["tank/data@a", "tank/data@b"]);
  });

  it("keeps a pool listed as held elsewhere until a forced import", async () => {
    const host = new FakeZfsHost();
    const { fileSystem } = host;
    const guid = host.addPool({ name: "tank", heldElsewhere: true });
    await expect(fileSystem.importPool(guid)).rejects.toMatchObject({ name: "PoolInUseElsewhere" });
    expect(await fileSystem.listImportablePools()).toEqual([expect.objectContaining({ heldElsewhere: true })]);
    await fileSystem.importPool(guid, { force: true });
    expect(await fileSystem.listImportedPools()).toHaveLength(1);
  });

  it("does not mount a canmount=noauto dataset on import", async () => {
    const host = new FakeZfsHost();
    const { fileSystem } = host;
    await fileSystem.importPool(host.addPool({ name: "tank", datasets: [{ name: "cold", canMount: "noauto" }] }));
    expect((await fileSystem.listDatasets("tank")).map((dataset) => [dataset.name, dataset.mounted])).toEqual([
      ["tank", true],
      ["tank/cold", false],
    ]);
  });

  it("seeds nested filesystems with their own mountpoints, zvols and an Other snapshot on one dataset", async () => {
    const host = new FakeZfsHost();
    const { fileSystem, zfs } = host;
    host.addPool({
      name: "tank",
      imported: true,
      datasets: [{ name: "data", mountpoint: "/srv/data" }, { name: "data/child" }, { name: "vm", type: "zvol" }],
    });
    host.addDataset("tank", { name: "legacy", mountpoint: null });
    host.addSnapshot({ dataset: "tank/data/child", name: "autosnap_2026-01-01_00:00:00_daily", createdAtEpochSeconds: 1767225600 });
    expect(await fileSystem.listDatasets("tank")).toEqual([
      { name: "tank", type: "filesystem", mounted: true, mountpoint: "/tank", canMount: "on", encrypted: false },
      { name: "tank/data", type: "filesystem", mounted: true, mountpoint: "/srv/data", canMount: "on", encrypted: false },
      { name: "tank/data/child", type: "filesystem", mounted: true, mountpoint: "/tank/data/child", canMount: "on", encrypted: false },
      { name: "tank/legacy", type: "filesystem", mounted: false, mountpoint: null, canMount: "on", encrypted: false },
      { name: "tank/vm", type: "zvol", mounted: false, mountpoint: null, canMount: null, encrypted: false },
    ]);
    expect(await zfs.listSnapshots("tank")).toEqual([
      expect.objectContaining({
        dataset: "tank/data/child",
        name: "autosnap_2026-01-01_00:00:00_daily",
        createdAtEpochSeconds: 1767225600,
      }),
    ]);
  });

  it("runs a scrub on its clock, moved on by advanceScan, and lists each seeded member in the status", async () => {
    let now = 1_796_000_000;
    const host = new FakeZfsHost({ clock: () => now });
    const { fileSystem } = host;
    host.addPool({ name: "tank", imported: true, devices: ["sdb"] });
    await fileSystem.startScrub("tank");
    host.advanceScan("tank", { progress: 0.4 });
    expect(await fileSystem.poolStatus("tank")).toEqual({
      state: "online",
      members: [
        { vdevGuid: expect.stringMatching(/^\d+$/), device: "sdb", state: "online", readErrors: 0, writeErrors: 0, checksumErrors: 0 },
      ],
      scan: {
        kind: "scrub",
        state: "running",
        progress: 0.4,
        startedAt: new Date(now * 1000).toISOString(),
        finishedAt: null,
        bytesRepaired: 0,
        errors: 0,
      },
      dataErrors: 0,
      message: null,
    });
    now += 60;
    host.advanceScan("tank", { finish: true });
    expect((await fileSystem.poolStatus("tank")).scan).toMatchObject({
      state: "finished",
      progress: 1,
      finishedAt: new Date(now * 1000).toISOString(),
    });
    expect(() => host.advanceScan("tank", { progress: 0.5 })).toThrow(/No scan runs/);
  });

  it("refuses to start or stop a scrub while a seeded resilver runs, and never stops the resilver", async () => {
    const host = new FakeZfsHost();
    const { fileSystem } = host;
    host.addPool({ name: "tank", imported: true });
    const resilver = {
      kind: "resilver",
      state: "running",
      progress: 0.1,
      startedAt: "2026-12-08T08:00:00.000Z",
      finishedAt: null,
      bytesRepaired: 0,
      errors: 0,
    } as const;
    host.seedScan("tank", resilver);
    await expect(fileSystem.startScrub("tank")).rejects.toMatchObject({ name: "ZfsOperationFailed", reason: "busy" });
    await expect(fileSystem.stopScrub("tank")).rejects.toMatchObject({ name: "ZfsOperationFailed", reason: "busy" });
    expect((await fileSystem.poolStatus("tank")).scan).toEqual(resilver);
  });
});

describe("FakeZfsHost views", () => {
  it("shares one state: a pool exported through the file system loses its snapshots until imported again", async () => {
    const host = new FakeZfsHost();
    const guid = host.addPool({ name: "tank", imported: true, datasets: [{ name: "data" }] });
    await host.zfs.createSnapshot("tank", "before");
    await host.fileSystem.exportPool("tank");
    await expect(host.zfs.listSnapshots("tank")).rejects.toMatchObject({ reason: "not-found" });
    await expect(host.zfs.hold("tank/data", "before")).rejects.toMatchObject({ reason: "not-found" });
    await host.fileSystem.importPool(guid);
    expect((await host.zfs.listSnapshots("tank")).map((snapshot) => snapshot.fullName)).toEqual(["tank@before", "tank/data@before"]);
  });

  it("injects failures into each view on its own", async () => {
    const host = new FakeZfsHost();
    host.addPool({ name: "tank", imported: true });
    host.fileSystem.failures.failNext("listImportedPools", new Error("file system down"));
    host.zfs.failures.failNext("version", new Error("zfs down"));
    await expect(host.fileSystem.listImportedPools()).rejects.toThrow("file system down");
    await expect(host.fileSystem.listImportedPools()).resolves.toHaveLength(1);
    await expect(host.zfs.version()).rejects.toThrow("zfs down");
    await expect(host.zfs.listSnapshots("tank")).resolves.toEqual([]);
    expect(host.fileSystem.failures).not.toBe(host.zfs.failures);
  });

  it("records each device whose labels were cleared, and refuses a kernel name", async () => {
    const { fileSystem } = new FakeZfsHost();
    await fileSystem.clearLabels("/dev/disk/by-id/usb-WD_Elements_1234-0:0-part1");
    await expect(fileSystem.clearLabels("/dev/sdb1")).rejects.toBeInstanceOf(InvalidBlockDevice);
    expect(fileSystem.clearedLabels).toEqual(["/dev/disk/by-id/usb-WD_Elements_1234-0:0-part1"]);
  });
});

describe("FakeDiskPreparation", () => {
  it("shows a seeded GPT's headers and protective MBR, and each partition's file system", async () => {
    const disks = new FakeDiskPreparation();
    disks.addDisk({ name: "sdb", sizeBytes: 1 << 30, partitions: [{ sizeBytes: 1 << 29, fileSystem: "zfs_member", label: "vault" }] });
    const layout = await disks.readLayout("sdb");
    expect(layout).toMatchObject({ sizeBytes: 1 << 30, tableType: "gpt" });
    expect(layout.partitions).toEqual([
      expect.objectContaining({ number: 1, sizeBytes: 1 << 29, fileSystem: "zfs_member", label: "vault" }),
    ]);
    expect(layout.signatures).toEqual([
      { device: "sdb", type: "gpt" },
      { device: "sdb", type: "gpt" },
      { device: "sdb", type: "PMBR" },
      { device: "sdb1", type: "zfs_member" },
    ]);
  });

  it("records each wipe and leaves the disk empty", async () => {
    const disks = new FakeDiskPreparation();
    disks.addDisk({ name: "sdb", partitions: [{ sizeBytes: 1 << 20 }], fileSystem: "zfs_member" });
    await disks.wipe("sdb");
    expect(disks.wiped).toEqual(["sdb"]);
    expect(await disks.readLayout("sdb")).toMatchObject({ tableType: null, partitions: [], signatures: [] });
  });

  it("fails one call when told to, and answers not-found for a disk it was not given", async () => {
    const disks = new FakeDiskPreparation();
    disks.addDisk({ name: "sdb" });
    disks.failures.failNext("wipe", new DiskPreparationFailed("sdb", "command-failed", "wipefs: error"));
    await expect(disks.wipe("sdb")).rejects.toMatchObject({ reason: "command-failed" });
    expect(disks.wiped).toEqual([]);
    await expect(disks.readLayout("sdc")).rejects.toMatchObject({ reason: "not-found" });
  });
});

describe("FakeSmartPort", () => {
  it("answers a healthy ATA report until a disk is given its own reading, and logs each read", async () => {
    const smart = new FakeSmartPort();
    expect(await smart.read("sdb")).toEqual({ kind: "report", report: healthySmartReport() });
    smart.setReport("sdc", { pendingSectors: 8 });
    smart.setReading("sdd", { kind: "unavailable", reason: "No pass-through." });
    expect(await smart.read("sdc")).toMatchObject({ kind: "report", report: { protocol: "ata", passed: true, pendingSectors: 8 } });
    expect(await smart.read("sdd")).toEqual({ kind: "unavailable", reason: "No pass-through." });
    smart.setDefaultReading({ kind: "unavailable", reason: "None." });
    expect(await smart.read("sde")).toEqual({ kind: "unavailable", reason: "None." });
    expect(smart.reads).toEqual(["sdb", "sdc", "sdd", "sde"]);
  });

  it("fails one read when told to", async () => {
    const smart = new FakeSmartPort();
    smart.failures.failNext("read", new CommandFailed(["smartctl"], 2, "open failed"));
    await expect(smart.read("sdb")).rejects.toBeInstanceOf(CommandFailed);
    await smart.read("sdb");
    expect(smart.reads).toEqual(["sdb"]);
  });
});
