import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperOperations } from "@notlost/contracts";
import { DiskPreparationFailed, ZfsOperationFailed, type DeviceLabel, type DeviceRef } from "@notlost/host";
import type { FakePartitionSeed } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIRMATION_LIFETIME_MS } from "../confirmations.ts";
import { writeBlockTree, type BlockTreeSeed } from "../testing/blockTree.ts";
import { createFakes, createTestHost, type HelperFakes, type TestHost } from "../testing/context.ts";
import { refusalOf } from "../testing/datasetHost.ts";
import { confirmationHandlers } from "./confirmation.ts";
import { poolAdditionHandlers } from "./poolAddition.ts";
import { preparationHandlers } from "./preparation.ts";

const call = { signal: new AbortController().signal };
const BUS_ID = "2-4";
const USB = { vendor: "1058", product: "Elements 25A3", serial: "S1" };
const FINGERPRINT = "1058:Elements 25A3:S1";
const MODEL = "WD Elements 25A3";
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
/** The Disk's own stored Pool, on partition 1. */
const VAULT_GUID = "1111";
/** The destroyed pool whose label partition 3 holds, which no one knows. */
const OLD_GUID = "7777";
const OLD_NAME = "old-photos";
const SDX: BlockTreeSeed["disks"][number] = {
  name: "sdx",
  majorMinor: "8:16",
  partitions: [
    { name: "sdx1", majorMinor: "8:17" },
    { name: "sdx2", majorMinor: "8:18" },
    { name: "sdx3", majorMinor: "8:19" },
  ],
};

const label = (poolName: string, poolGuid: string, state: DeviceLabel["state"], wholeDisk = false): DeviceLabel => ({
  poolName,
  poolGuid,
  state,
  wholeDisk,
});
const zfsMember = (zfsLabel: DeviceLabel | null, more: Partial<FakePartitionSeed> = {}): Partial<FakePartitionSeed> => ({
  fileSystem: "zfs_member",
  label: zfsLabel?.poolName ?? null,
  zfsLabel,
  ...more,
});

/** Partition 1 the Disk's Pool `vault`, exported; partition 2 empty; partition 3 a destroyed pool's label. */
const VAULT_PARTITION: FakePartitionSeed = { startBytes: MIB, sizeBytes: 10 * GIB, ...zfsMember(label("vault", VAULT_GUID, "exported")) };
const EMPTY_PARTITION: FakePartitionSeed = { startBytes: 10 * GIB + MIB, sizeBytes: 5 * GIB };
const DESTROYED_PARTITION: FakePartitionSeed = {
  startBytes: 20 * GIB,
  sizeBytes: 5 * GIB,
  ...zfsMember(label(OLD_NAME, OLD_GUID, "destroyed")),
};

let directory: string;
let fakes: HelperFakes;
let host: TestHost;
let poolsRoot: string;
let now: number;

/** Seeds `sdx`, 100 GiB, with these partitions on a GPT, or another table. */
function seedDisk(partitions: readonly FakePartitionSeed[], tableType?: "dos" | null): void {
  fakes.diskPreparation.addDisk({ name: "sdx", sizeBytes: 100 * GIB, partitions, ...(tableType === undefined ? {} : { tableType }) });
}

/** The Disk's Pool `vault` on partition 1, imported or not. */
async function seedVault(imported: boolean): Promise<void> {
  const uuid = (await fakes.diskPreparation.readLayout("sdx")).partitions[0]?.uuid ?? null;
  fakes.zfsHost.addPool({
    name: "vault",
    guid: VAULT_GUID,
    imported,
    members: [{ vdevGuid: "9001", disk: "sdx", partitionUuid: uuid, partitionNumber: 1, wholeDisk: false }],
  });
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-pool-addition-"));
  poolsRoot = join(directory, "root");
  mkdirSync(poolsRoot);
  now = Date.parse("2026-12-08T10:00:00.000Z");
  fakes = createFakes();
  fakes.usb.addDevice({ busId: BUS_ID, ...USB, model: MODEL, bound: true, blockDevices: ["sdx"] });
  seedDisk([VAULT_PARTITION, EMPTY_PARTITION, DESTROYED_PARTITION]);
  await seedVault(false);
  host = hostWith();
  host.seedDisk({ ...USB, poolName: "vault", poolGuid: VAULT_GUID });
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

interface HostSetup {
  readonly tree?: Partial<BlockTreeSeed>;
  readonly protectedPools?: readonly string[];
}

/** A host on the same fakes; the database is the new host's own, so a stored Disk is seeded again. */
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

/** `hostWith`, with the Disk stored. */
function storedHostWith(setup: HostSetup = {}): TestHost {
  const made = hostWith(setup);
  made.seedDisk({ ...USB, poolName: "vault", poolGuid: VAULT_GUID });
  return made;
}

const handlers = () => poolAdditionHandlers(host.context);
const readSpaces = (busId = BUS_ID) => handlers()["disk.readPoolSpaces"]({ busId }, call);
const addPartition = (startBytes: number, sizeBytes: number | "rest", busId = BUS_ID) =>
  handlers()["disk.addPartition"]({ busId, startBytes, sizeBytes }, call);
const issueClear = (partition = 3, busId = BUS_ID) =>
  confirmationHandlers(host.context)["confirmation.issue"]({ operation: "partition.clearDestroyedPool", target: busId, partition }, call);
const clear = (confirmation?: { id: string; typed: string }, partition = 3, busId = BUS_ID) =>
  handlers()["partition.clearDestroyedPool"]({ busId, partition, ...(confirmation === undefined ? {} : { confirmation }) }, call);
const createPool = (name: string, partition: number | "whole", busId = BUS_ID) =>
  preparationHandlers(host.context)["pool.create"]({ name, device: { busId, partition }, storedDisk: true }, call);

/** Issues a clear of partition 3 and uses it, typed right. */
async function clearConfirmed(partition = 3) {
  const issued = await issueClear(partition);
  return clear({ id: issued.confirmationId, typed: issued.phrase }, partition);
}

const refOf = async (number: number): Promise<DeviceRef> =>
  `/dev/disk/by-partuuid/${(await fakes.diskPreparation.readLayout("sdx")).partitions.find((p) => p.number === number)?.uuid ?? ""}`;

/** What a refusal must not have done: no partition added, no label cleared, no pool made. */
async function nothingChanged(): Promise<void> {
  expect((await fakes.diskPreparation.readLayout("sdx")).partitions.map((partition) => partition.number)).toEqual([1, 2, 3]);
  expect(fakes.fileSystem.clearedLabels).toEqual([]);
  expect((await fakes.fileSystem.listImportedPools()).map((pool) => pool.name)).toEqual([]);
}

/** Partition 1 `vault`, and partition 2 as seeded. */
function seedSecondPartition(seed: Partial<FakePartitionSeed>): void {
  seedDisk([VAULT_PARTITION, { ...EMPTY_PARTITION, ...seed }]);
}

async function secondSpace() {
  return (await readSpaces()).spaces.find((space) => space.kind !== "free-space" && space.number === 2);
}

describe("disk.readPoolSpaces", () => {
  it("lists the free spaces and each Partition with what it holds, by start", async () => {
    const read = await readSpaces();
    expect(helperOperations["disk.readPoolSpaces"].result.safeParse(read).success).toBe(true);
    expect(read.blocked).toBeNull();
    expect(read.layout).toMatchObject({ sizeBytes: 100 * GIB, tableType: "gpt", logicalSectorBytes: 512 });
    expect(read.spaces).toEqual([
      { kind: "refused-partition", number: 1, sizeBytes: 10 * GIB, reason: "pool-label", found: "vault" },
      { kind: "empty-partition", number: 2, sizeBytes: 5 * GIB },
      { kind: "free-space", startBytes: 15 * GIB + MIB, sizeBytes: 5 * GIB - MIB },
      { kind: "destroyed-pool", number: 3, sizeBytes: 5 * GIB, oldPool: { name: OLD_NAME, guid: OLD_GUID } },
      { kind: "free-space", startBytes: 25 * GIB, sizeBytes: 75 * GIB - MIB },
    ]);
  });

  it("reads a Disk whose Pool is imported, as it only reads", async () => {
    await fakes.fileSystem.importPool(VAULT_GUID);
    expect((await readSpaces()).spaces[0]).toMatchObject({ reason: "pool-label", found: "vault" });
  });

  it("refuses a bus id that isn't a listed USB device", async () => {
    expect(await refusalOf(readSpaces("9-9"))).toBe("NotFound");
  });

  it("refuses a disk holding a system pool", async () => {
    host = storedHostWith({ protectedPools: ["vault"] });
    expect(await refusalOf(readSpaces())).toBe("NotAllowed/target-system");
  });

  it("refuses a USB disk that isn't a stored Disk", async () => {
    host = hostWith();
    expect(await refusalOf(readSpaces())).toBe("NotAllowed/not-stored");
  });

  it("blocks an MBR Disk, with no space", async () => {
    seedDisk([{ sizeBytes: 10 * GIB, fileSystem: "ntfs" }], "dos");
    expect(await readSpaces()).toMatchObject({ blocked: "wrong-table", spaces: [] });
  });

  it("blocks a Disk with no table, with no space", async () => {
    seedDisk([], null);
    expect(await readSpaces()).toMatchObject({ blocked: "wrong-table", spaces: [] });
  });

  it("blocks a Disk holding a Whole-disk Pool, with no space", async () => {
    seedDisk([{ sizeBytes: 50 * GIB, ...zfsMember(label("vault", VAULT_GUID, "exported", true)) }]);
    expect(await readSpaces()).toMatchObject({ blocked: "whole-disk-pool", spaces: [] });
  });

  it("refuses a Partition with another file system, by its type", async () => {
    seedSecondPartition({ fileSystem: "ext4", label: "photos" });
    expect(await secondSpace()).toMatchObject({ kind: "refused-partition", reason: "file-system", found: "ext4" });
  });

  it("refuses a Partition with an active pool's label", async () => {
    seedSecondPartition(zfsMember(label("live", "4242", "active")));
    expect(await secondSpace()).toMatchObject({ kind: "refused-partition", reason: "pool-label", found: "live" });
  });

  it("refuses a Partition with an exported pool's label, which may be someone else's live pool", async () => {
    seedSecondPartition(zfsMember(label("theirs", "4242", "exported")));
    expect(await secondSpace()).toMatchObject({ kind: "refused-partition", reason: "pool-label", found: "theirs" });
  });

  it("refuses a Partition with a signature it doesn't know", async () => {
    seedSecondPartition({ signatures: ["crypto_LUKS"] });
    expect(await secondSpace()).toMatchObject({ kind: "refused-partition", reason: "unknown-signature", found: "crypto_LUKS" });
  });

  it("refuses a Partition with a ZFS label beside another signature", async () => {
    seedSecondPartition(zfsMember(label(OLD_NAME, OLD_GUID, "destroyed"), { signatures: ["zfs_member", "ext4"] }));
    expect(await secondSpace()).toMatchObject({ kind: "refused-partition", reason: "unknown-signature", found: "ext4" });
  });

  it("refuses a ZFS member whose label zdb can't read", async () => {
    seedSecondPartition(zfsMember(null));
    expect(await secondSpace()).toMatchObject({ kind: "refused-partition", reason: "unknown-signature", found: "zfs_member" });
  });

  it("refuses a destroyed pool's label whose GUID a stored Pool has", async () => {
    host.seedDisk({ vendor: "aaaa", product: "other", serial: "S2", poolName: OLD_NAME, poolGuid: OLD_GUID });
    expect((await readSpaces()).spaces[3]).toMatchObject({ kind: "refused-partition", number: 3, reason: "known-pool", found: OLD_NAME });
  });

  it("refuses a destroyed pool's label whose GUID an imported pool has", async () => {
    fakes.zfsHost.addPool({ name: "elsewhere", guid: OLD_GUID, imported: true, devices: ["sdy"] });
    expect((await readSpaces()).spaces[3]).toMatchObject({ kind: "refused-partition", reason: "known-pool", found: OLD_NAME });
  });

  it("refuses a destroyed pool's label whose GUID an importable pool has", async () => {
    fakes.zfsHost.addPool({ name: "elsewhere", guid: OLD_GUID, imported: false, devices: ["sdy"] });
    expect((await readSpaces()).spaces[3]).toMatchObject({ kind: "refused-partition", reason: "known-pool", found: OLD_NAME });
  });
});

/** A write the guard checks first: a partition at the end. */
const write = () => addPartition(25 * GIB, GIB);

describe("the guard a stored Disk to add a pool to", () => {
  it("refuses a bus id that isn't a listed USB device", async () => {
    expect(await refusalOf(addPartition(25 * GIB, GIB, "9-9"))).toBe("NotFound");
  });

  it("refuses a disk that isn't a stored Disk", async () => {
    host = hostWith();
    expect(await refusalOf(write())).toBe("NotAllowed/not-stored");
  });

  it("refuses a disk holding a system pool, before anything else", async () => {
    host = hostWith({ protectedPools: ["vault"], tree: { swaps: ["/dev/sdx2"] } });
    expect(await refusalOf(write())).toBe("NotAllowed/target-system");
  });

  it("refuses a Disk with a mounted Partition", async () => {
    host = storedHostWith({ tree: { mounts: [{ majorMinor: "8:18", mountPoint: "/media/x", source: "/dev/sdx2" }] } });
    expect(await refusalOf(write())).toBe("NotAllowed/target-in-use");
  });

  it("refuses a Disk with a Partition in swap", async () => {
    host = storedHostWith({ tree: { swaps: ["/dev/sdx2"] } });
    expect(await refusalOf(write())).toBe("NotAllowed/target-in-use");
  });

  it("refuses a Disk with a held Partition", async () => {
    host = storedHostWith({
      tree: {
        disks: [
          {
            ...SDX,
            partitions: [
              { name: "sdx1", majorMinor: "8:17" },
              { name: "sdx2", majorMinor: "8:18", holders: ["dm-0"] },
            ],
          },
        ],
      },
    });
    expect(await refusalOf(write())).toBe("NotAllowed/target-in-use");
  });

  it("refuses a Disk whose own Pool is still imported, the check right before sgdisk", async () => {
    await fakes.fileSystem.importPool(VAULT_GUID);
    expect(await refusalOf(write())).toBe("NotAllowed/target-in-use");
    expect((await fakes.diskPreparation.readLayout("sdx")).partitions).toHaveLength(3);
  });

  it("refuses an MBR Disk", async () => {
    seedDisk([{ sizeBytes: 10 * GIB, fileSystem: "ntfs" }], "dos");
    expect(await refusalOf(write())).toBe("NotAllowed/wrong-table");
  });

  it("refuses a Disk with no table", async () => {
    seedDisk([], null);
    expect(await refusalOf(write())).toBe("NotAllowed/wrong-table");
  });

  it("refuses a Disk holding a Whole-disk Pool", async () => {
    seedDisk([{ sizeBytes: 50 * GIB, ...zfsMember(label("vault", VAULT_GUID, "exported", true)) }]);
    expect(await refusalOf(addPartition(50 * GIB + MIB, GIB))).toBe("NotAllowed/whole-disk-pool");
  });
});

describe("disk.addPartition", () => {
  it("writes a Partition of the file system's type into a gap between Partitions and keeps the others", async () => {
    const before = await fakes.diskPreparation.readLayout("sdx");
    const answer = await addPartition(15 * GIB + MIB, "rest");
    expect(helperOperations["disk.addPartition"].result.safeParse(answer).success).toBe(true);
    expect(answer.partition).toMatchObject({
      number: 4,
      typeGuid: fakes.fileSystem.partitionType,
      startBytes: 15 * GIB + MIB,
      sizeBytes: 5 * GIB - MIB,
    });
    const after = await fakes.diskPreparation.readLayout("sdx");
    expect(after.partitions.slice(0, 3)).toEqual(before.partitions);
  });

  it("writes a Partition of a size asked into the gap at the end", async () => {
    const { partition } = await addPartition(25 * GIB, 10 * GIB);
    expect(partition).toMatchObject({ number: 4, startBytes: 25 * GIB, sizeBytes: 10 * GIB });
    expect((await readSpaces()).spaces.at(-1)).toEqual({ kind: "free-space", startBytes: 35 * GIB, sizeBytes: 65 * GIB - MIB });
  });

  it("refuses a start that isn't a free space's own", async () => {
    expect(await refusalOf(addPartition(25 * GIB + MIB, GIB))).toBe("NotAllowed/space-not-free");
    await nothingChanged();
  });

  it("refuses a start inside a Partition, which isn't a gap", async () => {
    expect(await refusalOf(addPartition(2 * MIB, GIB))).toBe("NotAllowed/space-not-free");
    await nothingChanged();
  });

  it("refuses a size bigger than the free space", async () => {
    expect(await refusalOf(addPartition(15 * GIB + MIB, 5 * GIB))).toBe("NotAllowed/space-not-free");
    await nothingChanged();
  });

  it("refuses a size under 64 MiB", async () => {
    expect(await refusalOf(addPartition(25 * GIB, 63 * MIB))).toBe("NotAllowed/space-too-small");
    await nothingChanged();
  });

  it("refuses a size that isn't whole MiB", async () => {
    expect(await refusalOf(addPartition(25 * GIB, GIB + 512))).toBe("NotAllowed/space-too-small");
    await nothingChanged();
  });

  it("answers the port's failure as CommandFailed", async () => {
    fakes.diskPreparation.failures.failNext("addPartition", new DiskPreparationFailed("sdx", "layout-changed", "partition 1 changed"));
    expect(await refusalOf(addPartition(25 * GIB, GIB))).toBe("CommandFailed");
  });
});

describe("partition.clearDestroyedPool", () => {
  it("issues with the old pool's name as the phrase and a preview from the label, while the Disk's Pool is imported", async () => {
    await fakes.fileSystem.importPool(VAULT_GUID);
    const ref = await refOf(3);
    const issued = await issueClear();
    expect(issued.phrase).toBe(OLD_NAME);
    expect(issued.preview).toEqual({
      operation: "partition.clearDestroyedPool",
      busId: BUS_ID,
      fingerprint: FINGERPRINT,
      disk: MODEL,
      partition: { number: 3, uuid: ref.slice("/dev/disk/by-partuuid/".length), sizeBytes: 5 * GIB },
      oldPool: { name: OLD_NAME, guid: OLD_GUID },
    });
  });

  it("clears the label once confirmed, leaving the Partition empty, and journals the GUID without the typed text", async () => {
    const ref = await refOf(3);
    const issued = await issueClear();
    const answer = await clear({ id: issued.confirmationId, typed: ` ${OLD_NAME} ` });
    expect(helperOperations["partition.clearDestroyedPool"].result.safeParse(answer).success).toBe(true);
    expect(answer).toEqual({ ok: true, message: null, cleared: { name: OLD_NAME, guid: OLD_GUID } });
    expect(fakes.fileSystem.clearedLabels).toEqual([ref]);
    expect((await readSpaces()).spaces[3]).toEqual({ kind: "empty-partition", number: 3, sizeBytes: 5 * GIB });
    expect(host.logger.lines.at(-1)?.fields).toEqual({
      operation: "partition.clearDestroyedPool",
      target: BUS_ID,
      partition: 3,
      identity: OLD_GUID,
      confirmationId: issued.confirmationId,
      outcome: "ok",
    });
    expect(JSON.stringify(host.logger.lines.at(-1))).not.toContain(OLD_NAME);
  });

  it("refuses to issue for an empty Partition", async () => {
    expect(await refusalOf(issueClear(2))).toBe("NotAllowed/partition-not-free");
  });

  it("refuses to issue for a Partition with an active pool's label", async () => {
    expect(await refusalOf(issueClear(1))).toBe("NotAllowed/partition-not-free");
  });

  it("refuses to issue for a Partition that isn't there", async () => {
    expect(await refusalOf(issueClear(9))).toBe("NotFound");
  });

  it("refuses to issue for a disk that isn't a stored Disk", async () => {
    host = hostWith();
    expect(await refusalOf(issueClear())).toBe("NotAllowed/not-stored");
  });

  it("refuses to clear a destroyed pool's label whose GUID is stored", async () => {
    host.seedDisk({ vendor: "aaaa", product: "other", serial: "S2", poolName: OLD_NAME, poolGuid: OLD_GUID });
    expect(await refusalOf(issueClear())).toBe("NotAllowed/partition-not-free");
  });

  it("refuses the use while the Disk's Pool is imported, before the confirmation is checked", async () => {
    const issued = await issueClear();
    await fakes.fileSystem.importPool(VAULT_GUID);
    expect(await refusalOf(clear({ id: issued.confirmationId, typed: issued.phrase }))).toBe("NotAllowed/target-in-use");
    expect(fakes.fileSystem.clearedLabels).toEqual([]);
    await fakes.fileSystem.exportPool("vault");
    expect(await clear({ id: issued.confirmationId, typed: issued.phrase })).toMatchObject({ ok: true });
  });

  it("refuses without a confirmation", async () => {
    expect(await refusalOf(clear())).toBe("NotAllowed/confirmation-required");
    await nothingChanged();
  });

  it("refuses the wrong typed text", async () => {
    const issued = await issueClear();
    expect(await refusalOf(clear({ id: issued.confirmationId, typed: "typed-secret" }))).toBe("NotAllowed/confirmation-mismatch");
    await nothingChanged();
    expect(host.logger.lines.at(-1)?.fields).toMatchObject({ outcome: "refused", reason: "confirmation-mismatch", identity: OLD_GUID });
    expect(JSON.stringify(host.logger.lines)).not.toContain("typed-secret");
  });

  it("refuses an expired confirmation", async () => {
    const issued = await issueClear();
    now += CONFIRMATION_LIFETIME_MS;
    expect(await refusalOf(clear({ id: issued.confirmationId, typed: issued.phrase }))).toBe("NotAllowed/confirmation-expired");
    await nothingChanged();
  });

  it("refuses a confirmation once the Partition was rewritten", async () => {
    const issued = await issueClear();
    seedDisk([VAULT_PARTITION, EMPTY_PARTITION, DESTROYED_PARTITION]);
    await seedVault(false);
    expect(await refusalOf(clear({ id: issued.confirmationId, typed: issued.phrase }))).toBe("NotAllowed/confirmation-stale");
    expect(fakes.fileSystem.clearedLabels).toEqual([]);
  });

  it("refuses a confirmation once the label names another destroyed pool of the same name", async () => {
    const issued = await issueClear();
    fakes.fileSystem.seedDeviceLabel(await refOf(3), label(OLD_NAME, "7778", "destroyed"));
    expect(await refusalOf(clear({ id: issued.confirmationId, typed: issued.phrase }))).toBe("NotAllowed/confirmation-stale");
    expect(fakes.fileSystem.clearedLabels).toEqual([]);
  });

  it("refuses the use once the label is no longer a destroyed pool's", async () => {
    const issued = await issueClear();
    fakes.fileSystem.seedDeviceLabel(await refOf(3), label(OLD_NAME, OLD_GUID, "active"));
    expect(await refusalOf(clear({ id: issued.confirmationId, typed: issued.phrase }))).toBe("NotAllowed/partition-not-free");
    expect(fakes.fileSystem.clearedLabels).toEqual([]);
  });

  it("refuses a confirmation issued for another Partition", async () => {
    seedDisk([
      VAULT_PARTITION,
      EMPTY_PARTITION,
      DESTROYED_PARTITION,
      { startBytes: 30 * GIB, sizeBytes: GIB, ...zfsMember(label(OLD_NAME, "8888", "destroyed")) },
    ]);
    const issued = await issueClear(3);
    expect(await refusalOf(clear({ id: issued.confirmationId, typed: issued.phrase }, 4))).toBe("NotAllowed/confirmation-mismatch");
    expect(fakes.fileSystem.clearedLabels).toEqual([]);
  });

  it("answers ok false with the host's message when labelclear fails, and journals it failed", async () => {
    const issued = await issueClear();
    fakes.fileSystem.failures.failNext("clearDestroyedPoolLabels", new ZfsOperationFailed("unknown", "labelclear failed"));
    expect(await clear({ id: issued.confirmationId, typed: issued.phrase })).toEqual({
      ok: false,
      message: "labelclear failed",
      cleared: { name: OLD_NAME, guid: OLD_GUID },
    });
    expect(host.logger.lines.at(-1)?.fields).toMatchObject({
      operation: "partition.clearDestroyedPool",
      identity: OLD_GUID,
      outcome: "failed",
    });
  });

  it("answers ok false when a signature is left on the Partition after labelclear", async () => {
    const issued = await issueClear();
    vi.spyOn(fakes.fileSystem, "clearDestroyedPoolLabels").mockResolvedValueOnce();
    expect(await clear({ id: issued.confirmationId, typed: issued.phrase })).toEqual({
      ok: false,
      message: "Partition 3 still holds zfs_member after its label was cleared.",
      cleared: { name: OLD_NAME, guid: OLD_GUID },
    });
  });
});

describe("pool.create on a stored Disk", () => {
  it("makes a Single pool on an empty Partition and notes it imported", async () => {
    const ref = await refOf(2);
    const { pool } = await createPool("media", 2);
    expect(helperOperations["pool.create"].result.safeParse({ pool }).success).toBe(true);
    expect(pool).toMatchObject({ name: "media", layout: "single" });
    expect(pool.members).toEqual([
      expect.objectContaining({ partitionUuid: ref.slice("/dev/disk/by-partuuid/".length), partitionNumber: 2 }),
    ]);
    expect(host.context.guard.isKnownPoolGuid(pool.guid)).toBe(true);
    expect(host.context.preparingDisks.createdPools((await fakes.usb.listDisks())[0] ?? fail())).toEqual([]);
  });

  it("makes a pool on a Partition whose destroyed pool's label was cleared", async () => {
    await clearConfirmed();
    const { pool } = await createPool(OLD_NAME, 3);
    expect(pool.members[0]).toMatchObject({ partitionNumber: 3 });
  });

  it("makes a pool on a Partition written into free space", async () => {
    const { partition } = await addPartition(25 * GIB, GIB);
    await expect(createPool("media", partition.number)).resolves.toMatchObject({ pool: { name: "media" } });
  });

  it("refuses the Whole disk", async () => {
    expect(await refusalOf(createPool("media", "whole"))).toBe("InvalidArguments");
    await nothingChanged();
  });

  it("refuses a Partition that isn't there", async () => {
    expect(await refusalOf(createPool("media", 9))).toBe("NotFound");
  });

  it("refuses a Partition with a destroyed pool's label not yet cleared", async () => {
    expect(await refusalOf(createPool("media", 3))).toBe("NotAllowed/partition-not-free");
    await nothingChanged();
  });

  it("refuses a Partition with a file system", async () => {
    seedSecondPartition({ fileSystem: "ext4" });
    expect(await refusalOf(createPool("media", 2))).toBe("NotAllowed/partition-not-free");
  });

  it("refuses a Partition with a pool's label", async () => {
    expect(await refusalOf(createPool("media", 1))).toBe("NotAllowed/partition-not-free");
  });

  it("refuses a name a pool on the host has", async () => {
    expect(await refusalOf(createPool("vault", 2))).toBe("NotAllowed/name-taken");
    await nothingChanged();
  });

  it("refuses a name whose folder isn't empty", async () => {
    mkdirSync(join(poolsRoot, "media"));
    writeFileSync(join(poolsRoot, "media", "file"), "x");
    expect(await refusalOf(createPool("media", 2))).toBe("NotAllowed/folder-not-empty");
  });

  it("refuses a name that isn't a valid new pool name", async () => {
    expect(await refusalOf(createPool("mirror", 2))).toBe("InvalidArguments");
  });

  it("refuses while the Disk's Pool is imported", async () => {
    await fakes.fileSystem.importPool(VAULT_GUID);
    expect(await refusalOf(createPool("media", 2))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a disk that isn't a stored Disk", async () => {
    host = hostWith();
    expect(await refusalOf(createPool("media", 2))).toBe("NotAllowed/not-stored");
  });
});

function fail(): never {
  throw new Error("no listed disk");
}
