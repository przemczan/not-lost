import { describe, expect, it } from "vitest";
import { CommandFailed, DiskPreparationFailed, InvalidBlockDevice, UsbDeviceAbsent, ZfsOperationFailed } from "../src/errors.ts";
import { FakeRsyncPort } from "../src/fakes/rsync.ts";
import { FakeSmartPort, healthySmartReport } from "../src/fakes/smart.ts";
import { FakeSmbPort } from "../src/fakes/smb.ts";
import { FakeUsbPort } from "../src/fakes/usb.ts";
import { FakeDiskPreparation, fakeWholeDiskRef } from "../src/fakes/diskPreparation.ts";
import { FakeZfsHost } from "../src/fakes/zfsHost.ts";
import { FAKE_POOL_FREE_BYTES } from "../src/fakes/zfsState.ts";
import type { RsyncEvent } from "../src/ports/rsync.ts";

const ZFS_TYPE = "6A898CC3-1DD2-11B2-99A6-080020736631";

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
    const space = { usedBytes: 0, availableBytes: FAKE_POOL_FREE_BYTES };
    const defaults = { compression: "off", quotaBytes: null, readOnly: false, sizeBytes: null, sparse: null };
    expect(await fileSystem.listDatasets("tank")).toEqual([
      { name: "tank", type: "filesystem", mounted: true, mountpoint: "/tank", canMount: "on", encrypted: false, ...space, ...defaults },
      {
        name: "tank/data",
        type: "filesystem",
        mounted: true,
        mountpoint: "/srv/data",
        canMount: "on",
        encrypted: false,
        ...space,
        ...defaults,
      },
      // A child without its own mountpoint follows its parent's down.
      {
        name: "tank/data/child",
        type: "filesystem",
        mounted: true,
        mountpoint: "/srv/data/child",
        canMount: "on",
        encrypted: false,
        ...space,
        ...defaults,
      },
      {
        name: "tank/legacy",
        type: "filesystem",
        mounted: false,
        mountpoint: null,
        canMount: "on",
        encrypted: false,
        ...space,
        ...defaults,
      },
      {
        name: "tank/vm",
        type: "zvol",
        mounted: false,
        mountpoint: null,
        canMount: null,
        encrypted: false,
        ...space,
        ...defaults,
        sizeBytes: 1048576,
        sparse: false,
      },
    ]);
    expect(await zfs.listSnapshots("tank")).toEqual([
      expect.objectContaining({
        dataset: "tank/data/child",
        name: "autosnap_2026-01-01_00:00:00_daily",
        createdAtEpochSeconds: 1767225600,
      }),
    ]);
  });

  it("seeds a zvol's size and thinness, and fails a thick create or grow beyond the free space with out of space", async () => {
    const host = new FakeZfsHost();
    const { fileSystem } = host;
    host.addPool({ name: "tank", imported: true, datasets: [{ name: "thin", type: "zvol", sizeBytes: 4194304, sparse: true }] });
    const thin = (await fileSystem.listDatasets("tank")).find((dataset) => dataset.name === "tank/thin");
    expect(thin).toMatchObject({ sizeBytes: 4194304, sparse: true });
    const tooBig = FAKE_POOL_FREE_BYTES + 1048576 - (FAKE_POOL_FREE_BYTES % 1048576);
    await expect(fileSystem.createZvol("tank/thick", tooBig, { sparse: false })).rejects.toMatchObject({
      name: "ZfsOperationFailed",
      message: expect.stringContaining("out of space"),
    });
    await fileSystem.createZvol("tank/sparse", tooBig, { sparse: true });
    await fileSystem.createZvol("tank/small", 1048576, { sparse: false });
    await expect(fileSystem.resizeZvol("tank/small", tooBig + 1048576)).rejects.toMatchObject({
      message: expect.stringContaining("out of space"),
    });
    await fileSystem.resizeZvol("tank/sparse", 1048576);
    await expect(fileSystem.createZvol("tank/thin/child", 1048576, { sparse: true })).rejects.toMatchObject({ reason: "not-found" });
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
        {
          vdevGuid: expect.stringMatching(/^\d+$/),
          device: "sdb",
          state: "online",
          readErrors: 0,
          writeErrors: 0,
          checksumErrors: 0,
          replacing: null,
        },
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

async function seeded() {
  const host = new FakeZfsHost();
  host.addPool({
    name: "tank",
    imported: true,
    datasets: [
      { name: "data", usedBytes: 100 },
      { name: "data/child", usedBytes: 10 },
      { name: "data/disk", type: "zvol", usedBytes: 1000 },
      { name: "pinned", mountpoint: "/srv/pinned" },
      { name: "pinned/inner" },
      { name: "vault", encrypted: true },
      { name: "vm", type: "zvol" },
    ],
  });
  host.addSnapshot({ dataset: "tank/data/child", name: "s", usedBytes: 5 });
  host.addSnapshot({ dataset: "tank/data", name: "s", usedBytes: 7 });
  return { host, fileSystem: host.fileSystem, zfs: host.zfs };
}
const listed = async (fileSystem: FakeZfsHost["fileSystem"]) =>
  new Map((await fileSystem.listDatasets("tank")).map((dataset) => [dataset.name, dataset]));

describe("FakeFileSystem datasets", () => {
  it("lists used as the bytes of the dataset, everything below it and their snapshots, and available as the pool's free space", async () => {
    const { fileSystem } = await seeded();
    const datasets = await listed(fileSystem);
    expect(datasets.get("tank/data")?.usedBytes).toBe(1122);
    expect(datasets.get("tank/data/child")?.usedBytes).toBe(15);
    expect(datasets.get("tank")?.usedBytes).toBe(1122);
    expect(datasets.get("tank/vm")?.availableBytes).toBe(FAKE_POOL_FREE_BYTES);
  });

  it("creates a dataset that inherits its parent's mountpoint and encryption, under a filesystem only", async () => {
    const { fileSystem } = await seeded();
    await fileSystem.createDataset("tank/pinned/new");
    await fileSystem.createDataset("tank/vault/secret");
    const datasets = await listed(fileSystem);
    expect(datasets.get("tank/pinned/new")).toMatchObject({ mountpoint: "/srv/pinned/new", mounted: true, encrypted: false });
    expect(datasets.get("tank/vault/secret")).toMatchObject({ mountpoint: "/tank/vault/secret", encrypted: true });
    await expect(fileSystem.createDataset("tank/vm/x")).rejects.toMatchObject({
      reason: "unknown",
      message: expect.stringMatching(/not a filesystem/),
    });
    await expect(fileSystem.createDataset("nope/x")).rejects.toMatchObject({ reason: "not-found" });
    await expect(fileSystem.createDataset("tank/data@x")).rejects.toMatchObject({ name: "ZfsOperationFailed" });
  });

  it("renames with the snapshots and clones' origins, moving only inherited mountpoints", async () => {
    const { host, fileSystem, zfs } = await seeded();
    host.addSnapshot({ dataset: "tank/pinned/inner", name: "origin" });
    host.addClone("tank/pinned/inner@origin", "tank/data/copy");
    host.addDataset("tank", { name: "data/copy" });
    await fileSystem.renameDataset("tank/pinned", "tank/data/pinned");
    const datasets = await listed(fileSystem);
    expect(datasets.get("tank/data/pinned")?.mountpoint).toBe("/srv/pinned");
    expect(datasets.get("tank/data/pinned/inner")?.mountpoint).toBe("/srv/pinned/inner");
    expect((await zfs.listSnapshots("tank")).map((snapshot) => snapshot.fullName)).toContain("tank/data/pinned/inner@origin");
    // The clone's origin moved with it, so the clone still holds it.
    expect(await fileSystem.destroy("tank/data/pinned", { dryRun: true })).toMatchObject({ ok: false });
    await fileSystem.renameDataset("tank/data/copy", "tank/copy");
    expect((await fileSystem.destroy("tank/data", { dryRun: true })).message).toMatch(/dependent clones[\s\S]*tank\/copy/);
    await expect(fileSystem.renameDataset("tank/data", "tank/data/below")).rejects.toMatchObject({ reason: "unknown" });
    await expect(fileSystem.renameDataset("tank/data", "tank/vm/data")).rejects.toMatchObject({
      message: expect.stringMatching(/not a filesystem/),
    });
    await expect(fileSystem.renameDataset("tank", "tank2")).rejects.toMatchObject({ name: "ZfsOperationFailed" });
  });

  it("previews and destroys a tree deepest first, refusing a held snapshot only at the real destroy", async () => {
    const { host, fileSystem, zfs } = await seeded();
    host.addSnapshot({ dataset: "tank/data/disk", name: "kept", holds: ["theirs"] });
    const preview = await fileSystem.destroy("tank/data", { dryRun: true });
    expect(preview).toEqual({
      candidates: [
        { name: "tank/data/child@s", type: "snapshot" },
        { name: "tank/data/child", type: "filesystem" },
        { name: "tank/data/disk@kept", type: "snapshot" },
        { name: "tank/data/disk", type: "zvol" },
        { name: "tank/data@s", type: "snapshot" },
        { name: "tank/data", type: "filesystem" },
      ],
      reclaimBytes: 1122,
      ok: true,
      message: null,
    });
    expect(await fileSystem.destroy("tank/data", { dryRun: false })).toEqual({
      candidates: [],
      reclaimBytes: 0,
      ok: false,
      message: "cannot destroy snapshot tank/data/disk@kept: dataset is busy",
    });
    expect((await listed(fileSystem)).has("tank/data/disk")).toBe(true);
    expect(await zfs.listSnapshots("tank")).toHaveLength(3);
  });

  it("destroys a tree with its snapshots once nothing holds them, and refuses a root dataset before failure injection", async () => {
    const { fileSystem, zfs } = await seeded();
    const outcome = await fileSystem.destroy("tank/data", { dryRun: false });
    expect(outcome).toMatchObject({ ok: true, reclaimBytes: 1122 });
    expect(outcome.candidates).toHaveLength(5);
    expect([...(await listed(fileSystem)).keys()]).toEqual(["tank", "tank/pinned", "tank/pinned/inner", "tank/vault", "tank/vm"]);
    expect(await zfs.listSnapshots("tank")).toEqual([]);
    fileSystem.failures.failNext("destroy", new Error("injected"));
    await expect(fileSystem.destroy("tank", { dryRun: true })).rejects.toMatchObject({ name: "InvalidDatasetTarget" });
    await expect(fileSystem.destroy("tank/vm", { dryRun: true })).rejects.toThrow("injected");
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

  it("gives a disk a usb by-id link unless seeded without one, and resolves each stable path", async () => {
    const disks = new FakeDiskPreparation();
    disks.addDisk({ name: "sdb", partitions: [{ sizeBytes: 1 << 20 }] });
    disks.addDisk({ name: "sdc", usbLink: false });
    expect(await disks.wholeDiskRef("sdb")).toBe("/dev/disk/by-id/usb-Fake_Disk_sdb-0:0");
    await expect(disks.wholeDiskRef("sdc")).rejects.toMatchObject({ name: "DiskPreparationFailed", disk: "sdc", reason: "not-found" });
    const [partition] = (await disks.readLayout("sdb")).partitions;
    expect(disks.resolveRef(`/dev/disk/by-partuuid/${partition?.uuid}`)).toEqual({
      disk: "sdb",
      partitionUuid: partition?.uuid,
      partitionNumber: 1,
      inUse: false,
    });
    expect(disks.resolveRef(fakeWholeDiskRef("sdb"))).toEqual({ disk: "sdb", partitionUuid: null, partitionNumber: null, inUse: true });
    expect(disks.resolveRef(fakeWholeDiskRef("sdc"))).toBeNull();
    expect(() => disks.resolveRef("/dev/sdb")).toThrow(InvalidBlockDevice);
  });
});

describe("FakeFileSystem pools on FakeDiskPreparation disks", () => {
  it("makes a pool on a whole disk, which ZFS partitions, and leaves its label after the destroy", async () => {
    const devices = new FakeDiskPreparation();
    devices.addDisk({ name: "sdb", sizeBytes: 1 << 30 });
    const host = new FakeZfsHost({ devices });
    const ref = await devices.wholeDiskRef("sdb");
    const pool = await host.fileSystem.createPool({ name: "vault", layout: "single", devices: [ref] });
    expect(pool).toMatchObject({ name: "vault", layout: "single", devices: ["sdb"], health: "ONLINE" });
    expect(pool.members).toEqual([
      { vdevGuid: expect.any(String), disk: "sdb", partitionUuid: null, partitionNumber: null, wholeDisk: true },
    ]);
    const layout = await devices.readLayout("sdb");
    expect(layout.tableType).toBe("gpt");
    expect(layout.partitions).toEqual([expect.objectContaining({ number: 1, fileSystem: "zfs_member", label: "vault" })]);

    await host.fileSystem.destroyPool("vault");
    expect(await host.fileSystem.listImportedPools()).toEqual([]);
    expect((await devices.readLayout("sdb")).signatures).toContainEqual({ device: "sdb1", type: "zfs_member" });
    // The label stays, so a new pool without -f is refused, as ZFS refuses it.
    await expect(host.fileSystem.createPool({ name: "vault", layout: "single", devices: [ref] })).rejects.toMatchObject({
      name: "ZfsOperationFailed",
    });
  });

  it("makes a pool on a Partition with a fresh GUID, and finds no device without disks", async () => {
    const devices = new FakeDiskPreparation();
    devices.addDisk({ name: "sdb", partitions: [{ sizeBytes: 1 << 30 }] });
    const host = new FakeZfsHost({ devices });
    const [partition] = (await devices.readLayout("sdb")).partitions;
    const ref = `/dev/disk/by-partuuid/${partition?.uuid}`;
    const pool = await host.fileSystem.createPool({ name: "vault", layout: "single", devices: [ref] });
    expect(pool.members).toEqual([
      { vdevGuid: expect.any(String), disk: "sdb", partitionUuid: partition?.uuid, partitionNumber: 1, wholeDisk: false },
    ]);
    expect(pool.guid).not.toBe(pool.members[0]?.vdevGuid);
    expect((await devices.readLayout("sdb")).partitions[0]).toMatchObject({ fileSystem: "zfs_member", label: "vault" });
    await expect(new FakeZfsHost().fileSystem.createPool({ name: "vault", layout: "single", devices: [ref] })).rejects.toMatchObject({
      reason: "not-found",
    });
  });

  it("writes a pool's label active, exported on export, active on import and destroyed on destroy, until it is cleared", async () => {
    const devices = new FakeDiskPreparation();
    devices.addDisk({ name: "sdb", partitions: [{ sizeBytes: 1 << 30 }] });
    const host = new FakeZfsHost({ devices });
    const ref = `/dev/disk/by-partuuid/${(await devices.readLayout("sdb")).partitions[0]?.uuid}`;
    await expect(host.fileSystem.readDeviceLabel(ref)).resolves.toBeNull();
    const pool = await host.fileSystem.createPool({ name: "vault", layout: "single", devices: [ref] });
    const labelled = { poolName: "vault", poolGuid: pool.guid, wholeDisk: false };
    await expect(host.fileSystem.readDeviceLabel(ref)).resolves.toEqual({ ...labelled, state: "active" });
    await host.fileSystem.exportPool("vault");
    await expect(host.fileSystem.readDeviceLabel(ref)).resolves.toEqual({ ...labelled, state: "exported" });
    await expect(host.fileSystem.clearDestroyedPoolLabels(ref)).rejects.toBeInstanceOf(ZfsOperationFailed);
    await expect(host.fileSystem.readDeviceLabel(ref)).resolves.toEqual({ ...labelled, state: "exported" });
    await host.fileSystem.importPool(pool.guid);
    await host.fileSystem.destroyPool("vault");
    await expect(host.fileSystem.readDeviceLabel(ref)).resolves.toEqual({ ...labelled, state: "destroyed" });
    await host.fileSystem.clearDestroyedPoolLabels(ref);
    await expect(host.fileSystem.readDeviceLabel(ref)).resolves.toBeNull();
    expect((await devices.readLayout("sdb")).signatures).toEqual([
      { device: "sdb", type: "gpt" },
      { device: "sdb", type: "gpt" },
      { device: "sdb", type: "PMBR" },
    ]);
    await expect(host.fileSystem.readDeviceLabel("/dev/sdb1")).rejects.toBeInstanceOf(InvalidBlockDevice);
  });

  it("reads a seeded label, and leaves another signature beside it when the label is cleared", async () => {
    const devices = new FakeDiskPreparation();
    const zfsLabel = { poolName: "old", poolGuid: "42", state: "destroyed" as const, wholeDisk: false };
    devices.addDisk({
      name: "sdb",
      partitions: [{ sizeBytes: 1 << 30, fileSystem: "zfs_member", signatures: ["zfs_member", "ext4"], zfsLabel }],
    });
    const host = new FakeZfsHost({ devices });
    const ref = `/dev/disk/by-partuuid/${(await devices.readLayout("sdb")).partitions[0]?.uuid}`;
    await expect(host.fileSystem.readDeviceLabel(ref)).resolves.toEqual(zfsLabel);
    await host.fileSystem.clearLabels(ref);
    const layout = await devices.readLayout("sdb");
    expect(layout.signatures.filter((signature) => signature.device === "sdb1")).toEqual([{ device: "sdb1", type: "ext4" }]);
    expect(devices.resolveRef(ref)?.inUse).toBe(true);
  });
});

describe("FakeDiskPreparation free space", () => {
  const MIB = 1 << 20;

  it("lays a written table out from 1 MiB, the rest up to the backup GPT, and seeds partitions at their starts", async () => {
    const disks = new FakeDiskPreparation();
    disks.addDisk({ name: "sdb", sizeBytes: 1024 * MIB });
    await disks.writePartitionTable("sdb", [
      { sizeBytes: 100 * MIB, typeGuid: ZFS_TYPE },
      { sizeBytes: "rest", typeGuid: ZFS_TYPE },
    ]);
    const layout = await disks.readLayout("sdb");
    expect(layout.partitions.map(({ startBytes, sizeBytes }) => ({ startBytes, sizeBytes }))).toEqual([
      { startBytes: MIB, sizeBytes: 100 * MIB },
      { startBytes: 101 * MIB, sizeBytes: 922 * MIB },
    ]);
    expect(layout).toMatchObject({ logicalSectorBytes: 512, freeSpaces: [] });

    disks.addDisk({
      name: "sdc",
      sizeBytes: 1024 * MIB,
      logicalSectorBytes: 4096,
      partitions: [{ sizeBytes: 100 * MIB }, { startBytes: 500 * MIB, sizeBytes: 100 * MIB }],
    });
    expect(await disks.readLayout("sdc")).toMatchObject({
      logicalSectorBytes: 4096,
      freeSpaces: [
        { startBytes: 101 * MIB, sizeBytes: 399 * MIB },
        { startBytes: 600 * MIB, sizeBytes: 423 * MIB },
      ],
    });
  });

  it("shows an MBR's signature and no free space", async () => {
    const disks = new FakeDiskPreparation();
    disks.addDisk({ name: "sdb", tableType: "dos", partitions: [{ sizeBytes: 100 * MIB, fileSystem: "ntfs" }] });
    const layout = await disks.readLayout("sdb");
    expect(layout).toMatchObject({ tableType: "dos", freeSpaces: [] });
    expect(layout.signatures).toEqual([
      { device: "sdb", type: "dos" },
      { device: "sdb1", type: "ntfs" },
    ]);
  });

  it("fails one addPartition when told to, after its own checks", async () => {
    const disks = new FakeDiskPreparation();
    disks.addDisk({ name: "sdb", sizeBytes: 1024 * MIB, partitions: [{ sizeBytes: 100 * MIB }] });
    disks.failures.failNext("addPartition", new DiskPreparationFailed("sdb", "layout-changed", "partition 1 changed"));
    await expect(disks.addPartition("sdb", { startBytes: 101 * MIB, sizeBytes: "rest", typeGuid: ZFS_TYPE })).rejects.toMatchObject({
      reason: "layout-changed",
    });
    expect((await disks.readLayout("sdb")).partitions).toHaveLength(1);
  });
});

/** A host with an imported Single pool `vault` on `sdb`'s Partition, and blank disks `sdc` and `sdd`, by their refs. */
async function singleOnDisks() {
  const devices = new FakeDiskPreparation();
  for (const name of ["sdb", "sdc", "sdd"]) devices.addDisk({ name, partitions: [{ sizeBytes: 1 << 30 }] });
  const host = new FakeZfsHost({ devices });
  const refOf = async (disk: string) => `/dev/disk/by-partuuid/${(await devices.readLayout(disk)).partitions[0]?.uuid}`;
  const pool = await host.fileSystem.createPool({ name: "vault", layout: "single", devices: [await refOf("sdb")] });
  const leaf = pool.members[0]?.vdevGuid ?? "";
  return { host, devices, fileSystem: host.fileSystem, leaf, sdc: await refOf("sdc"), sdd: await refOf("sdd") };
}
const sides = async (fileSystem: FakeZfsHost["fileSystem"]) =>
  (await fileSystem.poolStatus("vault")).members.map(({ vdevGuid, device, state, replacing }) => ({
    vdevGuid,
    device,
    state,
    replacing,
  }));

describe("FakeFileSystem attach and replace", () => {
  it("attaches a device to a Single pool, making a mirror that resilvers until finishResilver", async () => {
    const { host, devices, fileSystem, leaf, sdc } = await singleOnDisks();
    const { vdevGuid } = await fileSystem.attachMirrorDevice("vault", leaf, sdc);
    expect(vdevGuid).not.toBe(leaf);
    expect(await sides(fileSystem)).toEqual([
      { vdevGuid: leaf, device: "sdb", state: "online", replacing: null },
      { vdevGuid, device: "sdc", state: "online", replacing: null },
    ]);
    expect((await devices.readLayout("sdc")).partitions[0]).toMatchObject({ fileSystem: "zfs_member", label: "vault" });
    const [pool] = await fileSystem.listImportedPools();
    expect(pool).toMatchObject({ layout: "mirror", devices: ["sdb", "sdc"], absentMembers: [] });
    expect(pool?.members.map((member) => member.vdevGuid)).toEqual([leaf, vdevGuid]);
    expect((await fileSystem.poolStatus("vault")).scan).toMatchObject({ kind: "resilver", state: "running", progress: 0 });
    await expect(fileSystem.startScrub("vault")).rejects.toMatchObject({ reason: "busy" });
    host.finishResilver("vault");
    expect((await fileSystem.poolStatus("vault")).scan).toMatchObject({ kind: "resilver", state: "finished", progress: 1 });
    expect((await fileSystem.poolStatus("vault")).members).toHaveLength(2);
    expect(() => host.finishResilver("vault")).toThrow(/No resilver runs/);
  });

  it("replaces a present side: old and new marked until the resilver ends, then the old one detached", async () => {
    const { host, fileSystem, leaf, sdc, sdd } = await singleOnDisks();
    const side = await fileSystem.attachMirrorDevice("vault", leaf, sdc);
    host.finishResilver("vault");
    const { vdevGuid } = await fileSystem.replaceMirrorDevice("vault", side.vdevGuid, sdd);
    expect(await sides(fileSystem)).toEqual([
      { vdevGuid: leaf, device: "sdb", state: "online", replacing: null },
      { vdevGuid: side.vdevGuid, device: "sdc", state: "online", replacing: "old" },
      { vdevGuid, device: "sdd", state: "online", replacing: "new" },
    ]);
    expect((await fileSystem.listImportedPools())[0]).toMatchObject({ layout: "mirror", devices: ["sdb", "sdc", "sdd"], health: "ONLINE" });
    await expect(fileSystem.replaceMirrorDevice("vault", side.vdevGuid, sdd)).rejects.toMatchObject({ name: "ZfsOperationFailed" });
    host.advanceScan("vault", { progress: 0.5 });
    expect((await fileSystem.poolStatus("vault")).members).toHaveLength(3);
    host.advanceScan("vault", { finish: true });
    expect(await sides(fileSystem)).toEqual([
      { vdevGuid: leaf, device: "sdb", state: "online", replacing: null },
      { vdevGuid, device: "sdd", state: "online", replacing: null },
    ]);
    const [pool] = await fileSystem.listImportedPools();
    expect(pool).toMatchObject({ layout: "mirror", devices: ["sdb", "sdd"], absentMembers: [] });
    expect(pool?.members.map((member) => member.vdevGuid)).toEqual([leaf, vdevGuid]);
  });

  it("replaces a missing side: degraded, its old leaf unavailable until the resilver ends, and no longer absent", async () => {
    const devices = new FakeDiskPreparation();
    devices.addDisk({ name: "sdd", partitions: [{ sizeBytes: 1 << 30 }] });
    const host = new FakeZfsHost({ devices });
    const present = { vdevGuid: "8001", disk: "sdb", partitionUuid: null, partitionNumber: null, wholeDisk: true };
    host.addPool({ name: "vault", imported: true, members: [present], absentMembers: ["8002"] });
    const ref = `/dev/disk/by-partuuid/${(await devices.readLayout("sdd")).partitions[0]?.uuid}`;
    const { vdevGuid } = await host.fileSystem.replaceMirrorDevice("vault", "8002", ref);
    expect(await sides(host.fileSystem)).toEqual([
      { vdevGuid: "8001", device: "sdb", state: "online", replacing: null },
      { vdevGuid: "8002", device: null, state: "unavailable", replacing: "old" },
      { vdevGuid, device: "sdd", state: "online", replacing: "new" },
    ]);
    expect((await host.fileSystem.poolStatus("vault")).state).toBe("degraded");
    expect((await host.fileSystem.listImportedPools())[0]).toMatchObject({ layout: "mirror", absentMembers: [], health: "DEGRADED" });
    host.finishResilver("vault");
    expect(await sides(host.fileSystem)).toEqual([
      { vdevGuid: "8001", device: "sdb", state: "online", replacing: null },
      { vdevGuid, device: "sdd", state: "online", replacing: null },
    ]);
    expect((await host.fileSystem.poolStatus("vault")).state).toBe("online");
    expect((await host.fileSystem.listImportedPools())[0]).toMatchObject({ layout: "mirror", absentMembers: [], health: "ONLINE" });
  });

  it("makes a wider mirror, other, of an attach onto a mirror, as ZFS allows", async () => {
    const { host, fileSystem, leaf, sdc, sdd } = await singleOnDisks();
    await fileSystem.attachMirrorDevice("vault", leaf, sdc);
    host.finishResilver("vault");
    await fileSystem.attachMirrorDevice("vault", leaf, sdd);
    expect((await fileSystem.listImportedPools())[0]?.layout).toBe("other");
  });

  it("refuses an unknown pool or leaf, a missing leaf to attach to, and a device in use or not there, changing nothing", async () => {
    const { fileSystem, leaf, sdc } = await singleOnDisks();
    await expect(fileSystem.attachMirrorDevice("ghost", leaf, sdc)).rejects.toMatchObject({ reason: "not-found" });
    await expect(fileSystem.attachMirrorDevice("vault", "4242", sdc)).rejects.toMatchObject({ name: "ZfsOperationFailed" });
    await expect(fileSystem.replaceMirrorDevice("vault", "4242", sdc)).rejects.toMatchObject({ name: "ZfsOperationFailed" });
    const missing = "/dev/disk/by-partuuid/3f2a5c1e-9b7d-4e0a-8c6f-1d2e3f4a5b6c";
    await expect(fileSystem.attachMirrorDevice("vault", leaf, missing)).rejects.toMatchObject({ reason: "not-found" });
    await fileSystem.attachMirrorDevice("vault", leaf, sdc);
    // sdc is the pool's own now: a second use of it is refused, as without -f.
    await expect(fileSystem.replaceMirrorDevice("vault", leaf, sdc)).rejects.toMatchObject({ name: "ZfsOperationFailed" });
    expect((await fileSystem.poolStatus("vault")).members).toHaveLength(2);
  });

  it("refuses to attach to a missing leaf, which only a replace takes", async () => {
    const host = new FakeZfsHost({ devices: new FakeDiskPreparation() });
    const present = { vdevGuid: "8001", disk: "sdb", partitionUuid: null, partitionNumber: null, wholeDisk: true };
    host.addPool({ name: "half", imported: true, members: [present], absentMembers: ["8002"] });
    const ref = "/dev/disk/by-partuuid/3f2a5c1e-9b7d-4e0a-8c6f-1d2e3f4a5b6c";
    await expect(host.fileSystem.attachMirrorDevice("half", "8002", ref)).rejects.toMatchObject({
      message: expect.stringMatching(/unavailable/),
    });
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
