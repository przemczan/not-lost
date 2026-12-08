import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperOperations } from "@notlost/contracts";
import { DiskPreparationFailed, ZfsOperationFailed, type UsbDisk } from "@notlost/host";
import { fakeWholeDiskRef } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIRMATION_LIFETIME_MS } from "../confirmations.ts";
import { usbLockKey } from "../locks.ts";
import { writeBlockTree, type BlockTreeSeed } from "../testing/blockTree.ts";
import { createFakes, createTestHost, readOnlyRefusal, reopenReadOnly, type HelperFakes, type TestHost } from "../testing/context.ts";
import { refusalOf } from "../testing/datasetHost.ts";
import { confirmationHandlers } from "./confirmation.ts";
import { preparationHandlers } from "./preparation.ts";

const call = { signal: new AbortController().signal };
const BUS_ID = "2-4";
const USB = { vendor: "1058", product: "Elements 25A3", serial: "S1" };
const FINGERPRINT = "1058:Elements 25A3:S1";
const MODEL = "WD Elements 25A3";
const GIB = 1024 * 1024 * 1024;
const SDX: BlockTreeSeed["disks"][number] = {
  name: "sdx",
  majorMinor: "8:16",
  partitions: [
    { name: "sdx1", majorMinor: "8:17" },
    { name: "sdx2", majorMinor: "8:18" },
  ],
};

let directory: string;
let fakes: HelperFakes;
let host: TestHost;
/** Stands for `/`, where a new pool's root dataset mounts. */
let poolsRoot: string;
let now: number;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-preparation-"));
  poolsRoot = join(directory, "root");
  mkdirSync(poolsRoot);
  now = Date.parse("2026-12-08T10:00:00.000Z");
  fakes = createFakes();
  fakes.usb.addDevice({ busId: BUS_ID, ...USB, model: MODEL, bound: true, blockDevices: ["sdx"] });
  fakes.diskPreparation.addDisk({
    name: "sdx",
    sizeBytes: 100 * GIB,
    partitions: [
      { sizeBytes: GIB, fileSystem: "ext4" },
      { sizeBytes: 2 * GIB, fileSystem: "zfs_member", label: "old" },
    ],
  });
  host = hostWith();
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

interface HostSetup {
  readonly tree?: Partial<BlockTreeSeed>;
  readonly protectedPools?: readonly string[];
}

function hostWith({ tree = {}, protectedPools = [] }: HostSetup = {}): TestHost {
  const hostDirectory = mkdtempSync(join(directory, "host-"));
  const blockUsage = writeBlockTree(join(hostDirectory, "tree"), { disks: [SDX], ...tree });
  return createTestHost({
    tmpDir: hostDirectory,
    fakes,
    blockUsage,
    protectedPools,
    mountpointRoots: { pools: poolsRoot, others: [] },
    now: () => now,
  });
}

const handlers = () => preparationHandlers(host.context);
const issue = (operation: "disk.wipe" | "pool.destroy", target: string) =>
  confirmationHandlers(host.context)["confirmation.issue"]({ operation, target }, call);

const readLayout = (busId = BUS_ID) => handlers()["disk.readLayout"]({ busId }, call);
const wipe = (confirmation?: { id: string; typed: string }, busId = BUS_ID) =>
  handlers()["disk.wipe"]({ busId, ...(confirmation === undefined ? {} : { confirmation }) }, call);
const writeTable = (partitions: { sizeBytes: number | "rest" }[], busId = BUS_ID) =>
  handlers()["disk.writePartitionTable"]({ busId, partitions }, call);
const createPool = (name: string, partition: number | "whole", busId = BUS_ID) =>
  handlers()["pool.create"]({ name, device: { busId, partition } }, call);
const destroyPool = (pool: string, confirmation?: { id: string; typed: string }) =>
  handlers()["pool.destroy"]({ pool, ...(confirmation === undefined ? {} : { confirmation }) }, call);

async function listed(busId = BUS_ID): Promise<UsbDisk> {
  const device = (await fakes.usb.listDisks()).find((candidate) => candidate.busId === busId);
  if (device === undefined) throw new Error(`no ${busId}`);
  return device;
}

/** Issues and uses a wipe confirmation, typed right. */
async function wipeConfirmed(): Promise<Awaited<ReturnType<typeof wipe>>> {
  const issued = await issue("disk.wipe", BUS_ID);
  return wipe({ id: issued.confirmationId, typed: issued.phrase });
}

/** Wipes the disk and writes two partitions, 10 GiB and the rest. */
async function preparedWithPartitions(): Promise<void> {
  await wipeConfirmed();
  await writeTable([{ sizeBytes: 10 * GIB }, { sizeBytes: "rest" }]);
}

/** The commands that change the disk or a pool, so a refusal can be shown to run none. */
function changes(): unknown[] {
  return [...fakes.fileSystem.clearedLabels, ...fakes.diskPreparation.wiped];
}

describe("disk.readLayout", () => {
  it("reads the layout of a USB disk that isn't being prepared", async () => {
    const read = await readLayout();
    expect(helperOperations["disk.readLayout"].result.safeParse(read).success).toBe(true);
    expect(read).toMatchObject({ beingPrepared: false, createdPools: [], layout: { sizeBytes: 100 * GIB, tableType: "gpt" } });
    expect(read.layout.partitions.map((partition) => partition.fileSystem)).toEqual(["ext4", "zfs_member"]);
  });

  it("refuses a bus id that isn't listed, a system pool's disk and a disk in use", async () => {
    expect(await refusalOf(readLayout("9-9"))).toBe("NotFound");
    fakes.zfsHost.addPool({ name: "rpool", imported: false, devices: ["sdx"] });
    expect(await refusalOf(hostWith({ protectedPools: ["rpool"] }).context.diskTargets.diskForRead(BUS_ID))).toBe(
      "NotAllowed/target-system",
    );
    host = hostWith({ tree: { mounts: [{ majorMinor: "8:17", mountPoint: "/media/x", source: "/dev/sdx1" }] } });
    expect(await refusalOf(readLayout())).toBe("NotAllowed/target-in-use");
  });

  it("refuses a disk holding another imported pool, but not one this preparation created", async () => {
    await preparedWithPartitions();
    const { pool } = await createPool("media", 1);
    expect(await readLayout()).toMatchObject({ beingPrepared: true, createdPools: [{ name: "media", guid: pool.guid }] });
    fakes.zfsHost.addPool({ name: "other", imported: true, devices: ["sdx"] });
    expect(await refusalOf(readLayout())).toBe("NotAllowed/target-in-use");
  });

  it("reads a stored Disk whose Pool is imported", async () => {
    const guid = fakes.zfsHost.addPool({ name: "tank", imported: true, devices: ["sdx"] });
    host.seedDisk({ ...USB, poolName: "tank", poolGuid: guid });
    const read = await readLayout();
    expect(read).toMatchObject({ beingPrepared: false, createdPools: [] });
    expect(read.layout.partitions).toHaveLength(2);
  });
});

describe("disk.wipe", () => {
  it("clears each ZFS member's labels by its stable path, wipes the disk and makes it being prepared", async () => {
    const before = await fakes.diskPreparation.readLayout("sdx");
    const issued = await issue("disk.wipe", BUS_ID);
    expect(issued.phrase).toBe(MODEL);
    expect(issued.preview).toEqual({
      operation: "disk.wipe",
      busId: BUS_ID,
      fingerprint: FINGERPRINT,
      model: MODEL,
      sizeBytes: 100 * GIB,
      product: USB.product,
      goes: {
        partitions: [
          { number: 1, sizeBytes: GIB, fileSystem: "ext4" },
          { number: 2, sizeBytes: 2 * GIB, fileSystem: "zfs_member" },
        ],
        pools: ["old"],
      },
    });
    const answer = await wipe({ id: issued.confirmationId, typed: `  ${MODEL} ` });
    expect(helperOperations["disk.wipe"].result.safeParse(answer).success).toBe(true);
    expect(answer).toEqual({
      ok: true,
      message: null,
      disk: { busId: BUS_ID, fingerprint: FINGERPRINT, model: MODEL, sizeBytes: 100 * GIB },
      goes: issued.preview.operation === "disk.wipe" ? issued.preview.goes : null,
    });
    expect(fakes.fileSystem.clearedLabels).toEqual([`/dev/disk/by-partuuid/${before.partitions[1]?.uuid ?? ""}`]);
    expect(fakes.diskPreparation.wiped).toEqual(["sdx"]);
    expect(host.context.preparingDisks.has(await listed())).toBe(true);
  });

  it("names the pools listed on the disk too, and takes the USB product name when the disk has no model", async () => {
    fakes.usb.addDevice({ busId: BUS_ID, ...USB, model: " ", bound: true, blockDevices: ["sdx"] });
    fakes.zfsHost.addPool({ name: "exported", imported: false, devices: ["sdx"] });
    const issued = await issue("disk.wipe", BUS_ID);
    expect(issued.phrase).toBe(USB.product);
    expect(issued.preview).toMatchObject({ goes: { pools: ["exported", "old"] } });
  });

  it("refuses a stored Disk before any command", async () => {
    host.seedDisk(USB);
    expect(await refusalOf(issue("disk.wipe", BUS_ID))).toBe("NotAllowed");
    expect(await refusalOf(wipe({ id: crypto.randomUUID(), typed: MODEL }))).toBe("NotAllowed");
    expect(changes()).toEqual([]);
  });

  it("refuses a disk holding a system pool (target-system) before any command", async () => {
    fakes.zfsHost.addPool({ name: "rpool", imported: false, devices: ["sdx"] });
    host = hostWith({ protectedPools: ["rpool"] });
    expect(await refusalOf(wipe({ id: crypto.randomUUID(), typed: MODEL }))).toBe("NotAllowed/target-system");
    expect(changes()).toEqual([]);
  });

  it("refuses a disk in use (target-in-use) before any command, with a confirmation issued before", async () => {
    const issued = await issue("disk.wipe", BUS_ID);
    fakes.zfsHost.addPool({ name: "other", imported: true, devices: ["sdx"] });
    expect(await refusalOf(wipe({ id: issued.confirmationId, typed: MODEL }))).toBe("NotAllowed/target-in-use");
    host = hostWith({ tree: { swaps: ["/dev/sdx2"] } });
    expect(await refusalOf(wipe({ id: crypto.randomUUID(), typed: MODEL }))).toBe("NotAllowed/target-in-use");
    expect(changes()).toEqual([]);
  });

  it("refuses a missing, unknown, wrong, expired, used or stale confirmation before any command", async () => {
    expect(await refusalOf(wipe())).toBe("NotAllowed/confirmation-required");
    expect(await refusalOf(wipe({ id: crypto.randomUUID(), typed: MODEL }))).toBe("NotAllowed/confirmation-required");

    let issued = await issue("disk.wipe", BUS_ID);
    expect(await refusalOf(wipe({ id: issued.confirmationId, typed: "wd elements 25a3" }))).toBe("NotAllowed/confirmation-mismatch");
    expect(await refusalOf(wipe({ id: issued.confirmationId, typed: MODEL }))).toBe("NotAllowed/confirmation-expired");

    issued = await issue("disk.wipe", BUS_ID);
    now += CONFIRMATION_LIFETIME_MS;
    expect(await refusalOf(wipe({ id: issued.confirmationId, typed: MODEL }))).toBe("NotAllowed/confirmation-expired");

    issued = await issue("disk.wipe", BUS_ID);
    // The same disk with a partition written since: what goes has changed.
    fakes.diskPreparation.addDisk({ name: "sdx", sizeBytes: 100 * GIB, partitions: [{ sizeBytes: GIB, fileSystem: "ext4" }] });
    expect(await refusalOf(wipe({ id: issued.confirmationId, typed: MODEL }))).toBe("NotAllowed/confirmation-stale");

    issued = await issue("disk.wipe", BUS_ID);
    // Another disk in the same port.
    fakes.usb.addDevice({ busId: BUS_ID, ...USB, serial: "S2", model: MODEL, bound: true, blockDevices: ["sdx"] });
    expect(await refusalOf(wipe({ id: issued.confirmationId, typed: MODEL }))).toBe("NotAllowed/confirmation-stale");

    fakes.usb.addDevice({ busId: "3-1", ...USB, serial: "S3", model: MODEL, bound: true, blockDevices: ["sdy"] });
    fakes.diskPreparation.addDisk({ name: "sdy" });
    host = hostWith({ tree: { disks: [SDX, { name: "sdy", majorMinor: "8:32" }] } });
    issued = await issue("disk.wipe", "3-1");
    expect(await refusalOf(wipe({ id: issued.confirmationId, typed: MODEL }))).toBe("NotAllowed/confirmation-mismatch");
    expect(changes()).toEqual([]);
  });

  it("answers ok: false with the host's message when a command fails, and leaves the disk not being prepared", async () => {
    const issued = await issue("disk.wipe", BUS_ID);
    fakes.diskPreparation.failures.failNext("wipe", new DiskPreparationFailed("sdx", "wipe-incomplete", "sdx still shows gpt"));
    const answer = await wipe({ id: issued.confirmationId, typed: MODEL });
    expect(answer).toMatchObject({
      ok: false,
      message: "sdx still shows gpt",
      disk: { fingerprint: FINGERPRINT },
      goes: { pools: ["old"] },
    });
    expect(host.context.preparingDisks.has(await listed())).toBe(false);
  });

  it("runs under the disk's lock", async () => {
    const issued = await issue("disk.wipe", BUS_ID);
    await host.context.locks.run(usbLockKey(BUS_ID), async () => {
      expect(await refusalOf(wipe({ id: issued.confirmationId, typed: MODEL }))).toBe("Busy");
    });
  });

  it("journals the confirmation id, the bus id and the fingerprint, never the typed text", async () => {
    const issued = await issue("disk.wipe", BUS_ID);
    await wipe({ id: issued.confirmationId, typed: `${MODEL} ` });
    expect(host.logger.lines.at(-1)?.fields).toEqual({
      operation: "disk.wipe",
      target: BUS_ID,
      identity: FINGERPRINT,
      confirmationId: issued.confirmationId,
      outcome: "ok",
    });
    expect(await refusalOf(wipe({ id: crypto.randomUUID(), typed: "typed-secret" }))).toBe("NotAllowed/confirmation-required");
    expect(host.logger.lines.at(-1)?.fields).toMatchObject({ operation: "disk.wipe", outcome: "refused", reason: "confirmation-required" });
    expect(JSON.stringify(host.logger.lines)).not.toContain("typed-secret");
  });
});

describe("disk.writePartitionTable", () => {
  it("writes the file system's partition type on a disk being prepared and notes what it wrote", async () => {
    await wipeConfirmed();
    const { partitions } = await writeTable([{ sizeBytes: 10 * GIB }, { sizeBytes: "rest" }]);
    expect(partitions.map((partition) => [partition.number, partition.typeGuid])).toEqual([
      [1, fakes.fileSystem.partitionType],
      [2, fakes.fileSystem.partitionType],
    ]);
    expect(partitions[0]?.sizeBytes).toBe(10 * GIB);
    // What it wrote doesn't make the disk's next step refuse it.
    expect(await refusalOf(host.context.diskTargets.diskBeingPrepared(BUS_ID))).toBe("none");
  });

  it("refuses a disk that isn't being prepared", async () => {
    expect(await refusalOf(writeTable([{ sizeBytes: "rest" }]))).toBe("NotAllowed");
  });

  it("refuses partitions that aren't whole MiB, with rest before the last, or that don't fit (InvalidArguments)", async () => {
    await wipeConfirmed();
    expect(await refusalOf(writeTable([{ sizeBytes: GIB + 1 }]))).toBe("InvalidArguments");
    expect(await refusalOf(writeTable([{ sizeBytes: "rest" }, { sizeBytes: GIB }]))).toBe("InvalidArguments");
    expect(await refusalOf(writeTable([{ sizeBytes: 100 * GIB }]))).toBe("InvalidArguments");
    expect(await refusalOf(writeTable([{ sizeBytes: 100 * GIB - 2 * 1024 * 1024 }, { sizeBytes: "rest" }]))).toBe("InvalidArguments");
    expect((await fakes.diskPreparation.readLayout("sdx")).partitions).toEqual([]);
  });

  it("refuses a disk with a table already (target-in-use)", async () => {
    await preparedWithPartitions();
    expect(await refusalOf(writeTable([{ sizeBytes: "rest" }]))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a disk being prepared with a signature someone else wrote (target-in-use)", async () => {
    await wipeConfirmed();
    fakes.diskPreparation.addDisk({ name: "sdx", sizeBytes: 100 * GIB, fileSystem: "ext4" });
    expect(await refusalOf(writeTable([{ sizeBytes: "rest" }]))).toBe("NotAllowed/target-in-use");
  });
});

describe("pool.create", () => {
  it("creates a Single pool on a partition by its stable path and notes it as imported and created here", async () => {
    await preparedWithPartitions();
    const layout = await fakes.diskPreparation.readLayout("sdx");
    const { pool } = await createPool("media", 1);
    expect(helperOperations["pool.create"].result.safeParse({ pool }).success).toBe(true);
    expect(pool).toMatchObject({ name: "media", layout: "single", members: [{ disk: "sdx", partitionUuid: layout.partitions[0]?.uuid }] });
    expect(host.context.guard.isKnownPoolGuid(pool.guid)).toBe(true);
    expect(host.context.preparingDisks.createdPools(await listed())).toEqual([{ name: "media", guid: pool.guid }]);
  });

  it("creates a second pool on the same disk, the first not counting as in use", async () => {
    await preparedWithPartitions();
    await createPool("media", 1);
    await expect(createPool("backup", 2)).resolves.toMatchObject({ pool: { name: "backup" } });
    expect((await readLayout()).createdPools.map((pool) => pool.name)).toEqual(["media", "backup"]);
  });

  it("creates a pool on the whole disk by its by-id path", async () => {
    await wipeConfirmed();
    const { pool } = await createPool("media", "whole");
    expect(pool.members).toMatchObject([{ disk: "sdx", wholeDisk: true }]);
    expect(fakes.diskPreparation.resolveRef(fakeWholeDiskRef("sdx"))?.disk).toBe("sdx");
  });

  it("refuses a disk that isn't being prepared", async () => {
    expect(await refusalOf(createPool("media", 1))).toBe("NotAllowed");
    expect(await fakes.fileSystem.listImportedPools()).toEqual([]);
  });

  it("refuses a partition with a signature, a partition that isn't there and a whole disk that isn't empty", async () => {
    await preparedWithPartitions();
    await createPool("media", 1);
    expect(await refusalOf(createPool("again", 1))).toBe("NotAllowed/target-in-use");
    expect(await refusalOf(createPool("again", 3))).toBe("NotFound");
    expect(await refusalOf(createPool("again", "whole"))).toBe("NotAllowed/target-in-use");
  });

  it("refuses an invalid name, and a name an imported or importable pool has (name-taken)", async () => {
    await preparedWithPartitions();
    expect(await refusalOf(createPool("mirror1", 1))).toBe("InvalidArguments");
    fakes.zfsHost.addPool({ name: "tank", imported: true, devices: ["sdq"] });
    fakes.zfsHost.addPool({ name: "away", imported: false, devices: ["sdq"] });
    expect(await refusalOf(createPool("tank", 1))).toBe("NotAllowed/name-taken");
    expect(await refusalOf(createPool("away", 1))).toBe("NotAllowed/name-taken");
  });

  it("refuses a name whose /<name> is a folder with files, such as etc, or a mount point", async () => {
    host = hostWith({ tree: { mounts: [{ majorMinor: "0:60", mountPoint: join(poolsRoot, "srv"), source: "/dev/sda3" }] } });
    await preparedWithPartitions();
    mkdirSync(join(poolsRoot, "etc"));
    writeFileSync(join(poolsRoot, "etc", "passwd"), "root:x:0:0\n");
    expect(await refusalOf(createPool("etc", 1))).toBe("NotAllowed/folder-not-empty");
    expect(await refusalOf(createPool("srv", 1))).toBe("NotAllowed/target-in-use");
    mkdirSync(join(poolsRoot, "empty"));
    expect(await refusalOf(createPool("empty", 1))).toBe("none");
    expect((await fakes.fileSystem.listImportedPools()).map((pool) => pool.name)).toEqual(["empty"]);
  });
});

/** Wipes the disk, writes two partitions and creates a pool on the first. */
async function created(name = "media"): Promise<string> {
  await preparedWithPartitions();
  return (await createPool(name, 1)).pool.guid;
}

describe("pool.destroy", () => {
  it("destroys a pool this preparation created after its confirmation, and forgets it", async () => {
    const guid = await created();
    const issued = await issue("pool.destroy", "media");
    expect(issued.phrase).toBe("media");
    expect(issued.preview).toEqual({
      operation: "pool.destroy",
      pool: "media",
      guid,
      sizeBytes: expect.any(Number),
      allocatedBytes: expect.any(Number),
      disks: [MODEL],
      datasets: 1,
      zvols: 0,
      snapshots: 0,
    });
    const answer = await destroyPool("media", { id: issued.confirmationId, typed: "media" });
    expect(helperOperations["pool.destroy"].result.safeParse(answer).success).toBe(true);
    expect(answer).toEqual({ ok: true, message: null, guid });
    expect(await fakes.fileSystem.listImportedPools()).toEqual([]);
    expect(host.context.preparingDisks.createdPools(await listed())).toEqual([]);
  });

  it("clears the labels of a pool it backs out, so a pool can be created on the partition again", async () => {
    await created();
    const partition = (await fakes.diskPreparation.readLayout("sdx")).partitions[0];
    const issued = await issue("pool.destroy", "media");
    expect(await destroyPool("media", { id: issued.confirmationId, typed: "media" })).toMatchObject({ ok: true });
    expect(fakes.fileSystem.clearedLabels.at(-1)).toBe(`/dev/disk/by-partuuid/${partition?.uuid ?? ""}`);
    expect((await fakes.diskPreparation.readLayout("sdx")).partitions[0]).toMatchObject({ fileSystem: null, label: null });
    await expect(createPool("media", 1)).resolves.toMatchObject({ pool: { name: "media" } });
    expect((await readLayout()).createdPools.map((pool) => pool.name)).toEqual(["media"]);
  });

  it("wipes the table ZFS wrote for a Whole disk pool it backs out, so the whole disk can be used again", async () => {
    await wipeConfirmed();
    await createPool("media", "whole");
    const issued = await issue("pool.destroy", "media");
    expect(await destroyPool("media", { id: issued.confirmationId, typed: "media" })).toMatchObject({ ok: true });
    expect(fakes.diskPreparation.wiped).toEqual(["sdx", "sdx"]);
    await expect(createPool("media", "whole")).resolves.toMatchObject({ pool: { name: "media" } });
  });

  it("answers ok: false when the labels of a pool it destroyed can't be cleared, and forgets the pool", async () => {
    await created();
    const issued = await issue("pool.destroy", "media");
    fakes.fileSystem.failures.failNext("clearLabels", new ZfsOperationFailed("unknown", "labelclear failed"));
    expect(await destroyPool("media", { id: issued.confirmationId, typed: "media" })).toMatchObject({
      ok: false,
      message: "Pool media is destroyed, but its labels could not be cleared: labelclear failed",
    });
    expect(await fakes.fileSystem.listImportedPools()).toEqual([]);
    expect(host.context.preparingDisks.createdPools(await listed())).toEqual([]);
  });

  it("is Busy, before the confirmation is used, while the disk of a pool it backs out is locked", async () => {
    await created();
    const issued = await issue("pool.destroy", "media");
    await host.context.locks.run(usbLockKey(BUS_ID), async () => {
      expect(await refusalOf(destroyPool("media", { id: issued.confirmationId, typed: "media" }))).toBe("Busy");
    });
    expect(await refusalOf(destroyPool("media", { id: issued.confirmationId, typed: "media" }))).toBe("none");
  });

  it("refuses a system pool (target-system) and a pool that isn't known", async () => {
    fakes.zfsHost.addPool({ name: "rpool", imported: true, devices: ["sda"] });
    fakes.zfsHost.addPool({ name: "stranger", imported: true, devices: ["sdx"] });
    host = hostWith({ protectedPools: ["rpool"] });
    expect(await refusalOf(issue("pool.destroy", "rpool"))).toBe("NotAllowed/target-system");
    expect(await refusalOf(destroyPool("rpool", { id: crypto.randomUUID(), typed: "rpool" }))).toBe("NotAllowed/target-system");
    expect(await refusalOf(destroyPool("stranger", { id: crypto.randomUUID(), typed: "stranger" }))).toBe("NotAllowed");
    expect(await refusalOf(destroyPool("ghost", { id: crypto.randomUUID(), typed: "ghost" }))).toBe("NotFound");
    expect((await fakes.fileSystem.listImportedPools()).map((pool) => pool.name).toSorted()).toEqual(["rpool", "stranger"]);
  });

  it("refuses a known pool with a device on an internal disk (target-system)", async () => {
    const guid = fakes.zfsHost.addPool({ name: "tank", imported: true, devices: ["sdx", "sda"] });
    host.seedDisk({ ...USB, poolName: "tank", poolGuid: guid });
    expect(await refusalOf(destroyPool("tank", { id: crypto.randomUUID(), typed: "tank" }))).toBe("NotAllowed/target-system");
  });

  it("refuses a known pool imported read-only (pool-read-only), issuing nothing", async () => {
    const guid = fakes.zfsHost.addPool({ name: "tank", imported: true, devices: ["sdx"] });
    host.seedDisk({ ...USB, poolName: "tank", poolGuid: guid });
    await reopenReadOnly(fakes, "tank");
    await expect(issue("pool.destroy", "tank")).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(destroyPool("tank", { id: crypto.randomUUID(), typed: "tank" })).rejects.toMatchObject(readOnlyRefusal("tank"));
    expect((await fakes.fileSystem.listImportedPools()).map((pool) => pool.name)).toEqual(["tank"]);
  });

  it("is Busy while a run or a file stream uses the pool", async () => {
    await created();
    const issued = await issue("pool.destroy", "media");
    const end = host.context.poolUse.begin("media", "files");
    expect(await refusalOf(issue("pool.destroy", "media"))).toBe("Busy");
    expect(await refusalOf(destroyPool("media", { id: issued.confirmationId, typed: "media" }))).toBe("Busy");
    end();
    expect(await refusalOf(destroyPool("media", { id: issued.confirmationId, typed: "media" }))).toBe("none");
  });

  it("refuses a pool with a dataset mounted elsewhere (target-in-use)", async () => {
    host = hostWith({ tree: { mounts: [{ majorMinor: "0:61", mountPoint: "/srv/bind", source: "media", fileSystemType: "zfs" }] } });
    await created();
    expect(await refusalOf(issue("pool.destroy", "media"))).toBe("NotAllowed/target-in-use");
    expect(await refusalOf(destroyPool("media", { id: crypto.randomUUID(), typed: "media" }))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a missing, wrong or stale confirmation before the command", async () => {
    await created();
    expect(await refusalOf(destroyPool("media"))).toBe("NotAllowed/confirmation-required");
    let issued = await issue("pool.destroy", "media");
    expect(await refusalOf(destroyPool("media", { id: issued.confirmationId, typed: "Media" }))).toBe("NotAllowed/confirmation-mismatch");
    issued = await issue("pool.destroy", "media");
    fakes.zfsHost.addSnapshot({ dataset: "media", name: "new" });
    expect(await refusalOf(destroyPool("media", { id: issued.confirmationId, typed: "media" }))).toBe("NotAllowed/confirmation-stale");
    expect((await fakes.fileSystem.listImportedPools()).map((pool) => pool.name)).toEqual(["media"]);
  });

  it("answers ok: false with the host's message when zpool destroy fails, keeping the pool as created", async () => {
    const guid = await created();
    const issued = await issue("pool.destroy", "media");
    fakes.fileSystem.failures.failNext("destroyPool", new ZfsOperationFailed("unknown", "cannot destroy 'media': pool is busy"));
    expect(await destroyPool("media", { id: issued.confirmationId, typed: "media" })).toEqual({
      ok: false,
      message: "cannot destroy 'media': pool is busy",
      guid,
    });
    expect(host.context.preparingDisks.createdPools(await listed())).toEqual([{ name: "media", guid }]);
    expect(host.logger.lines.at(-1)?.fields).toMatchObject({ operation: "pool.destroy", outcome: "failed" });
  });

  it("journals the confirmation id, the pool and its GUID, never the typed text", async () => {
    const guid = await created();
    expect(await refusalOf(destroyPool("media", { id: crypto.randomUUID(), typed: "typed-secret" }))).toBe(
      "NotAllowed/confirmation-required",
    );
    const issued = await issue("pool.destroy", "media");
    await destroyPool("media", { id: issued.confirmationId, typed: "media" });
    expect(host.logger.lines.at(-1)?.fields).toEqual({
      operation: "pool.destroy",
      target: "media",
      identity: guid,
      confirmationId: issued.confirmationId,
      outcome: "ok",
    });
    expect(JSON.stringify(host.logger.lines)).not.toContain("typed-secret");
  });
});
