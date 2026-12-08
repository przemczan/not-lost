import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  InvalidBlockDevice,
  InvalidDatasetProperty,
  InvalidDatasetTarget,
  InvalidPoolName,
  InvalidZvolSize,
  PoolInUseElsewhere,
  ZfsOperationFailed,
} from "../errors.ts";
import type { Dataset, DatasetPropertyChanges, DeviceRef, FileSystemPort } from "../ports/fileSystem.ts";

export interface FileSystemHarness {
  readonly port: FileSystemPort;
  /**
   * A new pool on one device, exported, with the root dataset, the filesystems `data`, `data/child` and `other`, and
   * the zvol `vol`. Names are unique per call.
   */
  createExportedPool(): Promise<{ name: string; guid: string }>;
  /** A new exported two-way mirror. Absent when the host cannot make one. */
  createExportedMirrorPool?(): Promise<{ name: string; guid: string }>;
  /**
   * A new exported two-way mirror whose one side's device is gone, with that side's vdev GUID. Absent when the host
   * cannot make one.
   */
  createExportedMirrorPoolMissingSide?(): Promise<{ name: string; guid: string; absentVdevGuid: string }>;
  /** Whether the pools' devices are disks, so members are listed; file-backed vdevs have none. */
  readonly listsMembers: boolean;
  /** A new exported pool that another system holds. Absent when the host cannot simulate it. */
  createPoolHeldElsewhere?(): Promise<{ name: string; guid: string }>;
  /** Takes the snapshot `dataset@name` of one dataset of an imported pool. */
  createSnapshot(dataset: string, name: string): Promise<void>;
  /** Clones `dataset@snapshot` to `cloneName`. Absent when the host cannot make one. */
  createClone?(snapshot: string, cloneName: string): Promise<void>;
  /** A device whose labels may be cleared. Absent when the host has none to spare, such as file-backed pools. */
  labelledDevice?(): Promise<DeviceRef>;
  /**
   * A device with nothing on it, by its stable path, for `createPool`, and a pool name no pool has, which cleanup
   * destroys if a case left it. Absent when the host has none to spare.
   */
  blankDevice?(): Promise<{ device: DeviceRef; poolName: string }>;
  cleanup(): Promise<void>;
}

const GUID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$/;

/** Kernel names, paths leaving `/dev/disk/by-id/`, and anything that is not a partition's unique id. */
export const INVALID_DEVICE_REFS = [
  "/dev/sdb",
  "sdb",
  "/dev/disk/by-id/../sda",
  "/dev/disk/by-id/a/b",
  "/dev/disk/by-id/",
  "/dev/disk/by-id/.",
  "/dev/disk/by-partuuid/not-a-uuid",
  "/dev/disk/by-path/x",
];

/** Names `createPool` refuses before running anything: empty, too long, not a letter first, ZFS's own, or a path or option. */
export const INVALID_NEW_POOL_NAMES = [
  "",
  "1pool",
  "-f",
  "a/b",
  "a@b",
  "a b",
  "mirror",
  "raidz2",
  "spares",
  "log",
  "cache",
  "c0t0d0",
  "x".repeat(129),
];

/** Members `attachMirrorDevice` and `replaceMirrorDevice` refuse before running anything: anything but a vdev GUID. */
export const INVALID_MEMBER_REFS = ["", "0", "012", "sdb1", "/dev/sdb1", "-f", "12a", "1".repeat(21)];

/** Names `destroyPool` refuses before running anything: no pool can have them. */
export const INVALID_EXISTING_POOL_NAMES = ["", "-f", "a/b", "a@b", "a#b", "1pool"];

/** The mountpoint a child named `leaf` inherits from `parent`. */
function childMountpoint(parent: Dataset | undefined, leaf: string): string | null {
  return parent?.mountpoint === null || parent === undefined ? null : `${parent.mountpoint.replace(/\/$/, "")}/${leaf}`;
}

export function describeFileSystemContract(name: string, makeHarness: () => Promise<FileSystemHarness>): void {
  describe(`FileSystemPort contract: ${name}`, () => {
    let harness: FileSystemHarness;
    let port: FileSystemPort;
    beforeEach(async () => {
      harness = await makeHarness();
      port = harness.port;
    });
    afterEach(async () => {
      await harness.cleanup();
    });

    async function importedPool(): Promise<string> {
      const pool = await harness.createExportedPool();
      await port.importPool(pool.guid);
      return pool.name;
    }

    /** The pool's status member with this vdev GUID. */
    const memberOf = async (pool: string, vdevGuid: string) =>
      (await port.poolStatus(pool)).members.find((member) => member.vdevGuid === vdevGuid);
    /** A Single pool made on a blank device, and its one leaf's vdev GUID. */
    async function singlePool(blankDevice: NonNullable<FileSystemHarness["blankDevice"]>) {
      const { device, poolName } = await blankDevice();
      await port.createPool({ name: poolName, layout: "single", devices: [device] });
      const [leaf] = (await port.poolStatus(poolName)).members;
      if (leaf === undefined) throw new Error(`Pool ${poolName} has no leaf.`);
      return { poolName, leafGuid: leaf.vdevGuid };
    }
    const byName = async (pool: string) => new Map((await port.listDatasets(pool)).map((dataset) => [dataset.name, dataset]));
    const names = async (pool: string) => [...(await byName(pool)).keys()].toSorted();

    it("lists an exported pool as importable, and an imported one as imported", async () => {
      const pool = await harness.createExportedPool();
      expect(await port.listImportablePools()).toContainEqual(
        expect.objectContaining({
          name: pool.name,
          guid: pool.guid,
          heldElsewhere: false,
          devices: expect.any(Array),
          layout: "single",
          members: expect.any(Array),
        }),
      );
      expect((await port.listImportedPools()).map((imported) => imported.name)).not.toContain(pool.name);

      await port.importPool(pool.guid);
      expect((await port.listImportablePools()).map((importable) => importable.name)).not.toContain(pool.name);
      expect(await port.listImportedPools()).toContainEqual(
        expect.objectContaining({
          name: pool.name,
          guid: pool.guid,
          health: "ONLINE",
          readOnly: false,
          sizeBytes: expect.any(Number),
          devices: expect.any(Array),
          layout: "single",
          members: expect.any(Array),
        }),
      );

      await port.exportPool(pool.name);
      expect((await port.listImportablePools()).map((importable) => importable.name)).toContain(pool.name);
    });

    it("reads a pool's layout and members from its labels, the same imported or not", async () => {
      const pool = await harness.createExportedPool();
      const importable = (await port.listImportablePools()).find((candidate) => candidate.guid === pool.guid);
      expect(importable?.members).toHaveLength(harness.listsMembers ? 1 : 0);
      const shapes = (importable?.members ?? []).map((member) => ({
        vdevGuid: /^\d+$/.test(member.vdevGuid),
        disk: member.disk !== "",
        // A Whole disk's member has no Partition; a Partition's has its unique id and number.
        partitionUuid: member.wholeDisk ? member.partitionUuid === null : typeof member.partitionUuid === "string",
        partitionNumber: member.wholeDisk
          ? member.partitionNumber === null
          : Number.isInteger(member.partitionNumber) && (member.partitionNumber ?? 0) > 0,
      }));
      expect(shapes).toEqual(shapes.map(() => ({ vdevGuid: true, disk: true, partitionUuid: true, partitionNumber: true })));
      await port.importPool(pool.guid);
      const imported = (await port.listImportedPools()).find((candidate) => candidate.guid === pool.guid);
      expect(imported?.layout).toBe(importable?.layout);
      expect(imported?.members).toEqual(importable?.members);
      // A whole Single pool has no side missing.
      expect(importable?.absentMembers).toEqual([]);
      expect(imported?.absentMembers).toEqual([]);
    });

    it("lists a two-way mirror as a mirror", async ({ skip }) => {
      const createExportedMirrorPool = harness.createExportedMirrorPool?.bind(harness);
      skip(createExportedMirrorPool === undefined);
      const pool = await createExportedMirrorPool!();
      const importable = (await port.listImportablePools()).find((candidate) => candidate.guid === pool.guid);
      expect(importable?.layout).toBe("mirror");
      expect(importable?.members).toHaveLength(harness.listsMembers ? 2 : 0);
      expect(new Set(importable?.members.map((member) => member.vdevGuid)).size).toBe(importable?.members.length);
      expect(importable?.absentMembers).toEqual([]);
      await port.importPool(pool.guid);
      const imported = (await port.listImportedPools()).find((candidate) => candidate.guid === pool.guid);
      expect(imported?.layout).toBe("mirror");
      expect(imported?.absentMembers).toEqual([]);
    });

    it("lists the vdev GUID of a mirror's missing side as absent, never as a member", async ({ skip }) => {
      const createMissingSide = harness.createExportedMirrorPoolMissingSide?.bind(harness);
      skip(createMissingSide === undefined);
      const pool = await createMissingSide!();
      expect(pool.absentVdevGuid).toMatch(/^\d+$/);
      const importable = (await port.listImportablePools()).find((candidate) => candidate.guid === pool.guid);
      expect(importable?.layout).toBe("mirror");
      expect(importable?.absentMembers).toEqual([pool.absentVdevGuid]);
      expect(importable?.members).toHaveLength(harness.listsMembers ? 1 : 0);
      expect(importable?.members.map((member) => member.vdevGuid)).not.toContain(pool.absentVdevGuid);
      await port.importPool(pool.guid);
      const imported = (await port.listImportedPools()).find((candidate) => candidate.guid === pool.guid);
      expect(imported?.layout).toBe("mirror");
      expect(imported?.absentMembers).toEqual([pool.absentVdevGuid]);
      expect(imported?.members).toEqual(importable?.members);
    });

    it("fails to import a pool that does not exist", async () => {
      await expect(port.importPool("1")).rejects.toBeInstanceOf(ZfsOperationFailed);
    });

    it("refuses a pool held by another system unless forced", async ({ skip }) => {
      const createPoolHeldElsewhere = harness.createPoolHeldElsewhere?.bind(harness);
      skip(createPoolHeldElsewhere === undefined);
      const pool = await createPoolHeldElsewhere!();
      expect(await port.listImportablePools()).toContainEqual(expect.objectContaining({ name: pool.name, heldElsewhere: true }));
      await expect(port.importPool(pool.guid)).rejects.toBeInstanceOf(PoolInUseElsewhere);
      await port.importPool(pool.guid, { force: true });
      expect((await port.listImportedPools()).map((imported) => imported.name)).toContain(pool.name);
    });

    it("imports a pool read-only, refuses a write to it, and imports it writable again after export", async () => {
      const pool = await harness.createExportedPool();
      await port.importPool(pool.guid, { readOnly: true });
      const imported = (await port.listImportedPools()).find((candidate) => candidate.guid === pool.guid);
      expect(imported?.readOnly).toBe(true);
      // Mounting writes nothing, so a read-only pool's datasets mount as usual.
      expect((await port.listDatasets(pool.name)).find((dataset) => dataset.name === `${pool.name}/data`)?.mounted).toBe(true);
      await expect(port.createDataset(`${pool.name}/new`)).rejects.toMatchObject({ reason: "read-only" });

      await port.exportPool(pool.name);
      await port.importPool(pool.guid);
      expect((await port.listImportedPools()).find((candidate) => candidate.guid === pool.guid)?.readOnly).toBe(false);
    });

    it("lists filesystems and zvols, and mounts and unmounts one", async () => {
      const pool = await importedPool();
      const mountedState = async () => (await port.listDatasets(pool)).find((dataset) => dataset.name === `${pool}/data`)?.mounted;
      const datasets = await port.listDatasets(pool);
      expect(datasets.map((dataset) => dataset.name).toSorted()).toEqual(
        [pool, `${pool}/data`, `${pool}/data/child`, `${pool}/other`, `${pool}/vol`].toSorted(),
      );
      const filesystems = datasets.filter((dataset) => dataset.type === "filesystem");
      expect(filesystems).toHaveLength(4);
      expect(filesystems.every((dataset) => dataset.mounted && dataset.canMount === "on" && !dataset.encrypted)).toBe(true);
      expect(filesystems.every((dataset) => dataset.mountpoint !== null)).toBe(true);
      expect(datasets.find((dataset) => dataset.name === `${pool}/vol`)).toEqual({
        name: `${pool}/vol`,
        type: "zvol",
        mounted: false,
        mountpoint: null,
        canMount: null,
        encrypted: false,
        usedBytes: expect.any(Number),
        availableBytes: expect.any(Number),
        compression: expect.any(String),
        quotaBytes: null,
        readOnly: false,
        sizeBytes: expect.any(Number),
        sparse: expect.any(Boolean),
      });
      expect(filesystems.every((dataset) => dataset.sizeBytes === null && dataset.sparse === null)).toBe(true);

      await port.unmountDataset(`${pool}/data/child`);
      await port.unmountDataset(`${pool}/data`);
      expect(await mountedState()).toBe(false);
      await port.mountDataset(`${pool}/data`);
      expect(await mountedState()).toBe(true);
    });

    it("lists each dataset's used and available bytes, a parent's used counting its children", async () => {
      const pool = await importedPool();
      const datasets = await port.listDatasets(pool);
      for (const dataset of datasets) {
        expect(Number.isSafeInteger(dataset.usedBytes) && dataset.usedBytes >= 0).toBe(true);
        expect(Number.isSafeInteger(dataset.availableBytes) && dataset.availableBytes > 0).toBe(true);
      }
      const used = (dataset: string) => datasets.find((candidate) => candidate.name === dataset)?.usedBytes ?? -1;
      expect(used(`${pool}/data`)).toBeGreaterThanOrEqual(used(`${pool}/data/child`));
      expect(used(pool)).toBeGreaterThanOrEqual(used(`${pool}/data`) + used(`${pool}/other`));
    });

    describe("datasets: create, rename and destroy", () => {
      it("creates a mounted filesystem whose mountpoint is inherited from its parent", async () => {
        const pool = await importedPool();
        await port.createDataset(`${pool}/data/new`);
        const datasets = await byName(pool);
        expect(datasets.get(`${pool}/data/new`)).toMatchObject({
          type: "filesystem",
          mounted: true,
          canMount: "on",
          encrypted: false,
          mountpoint: childMountpoint(datasets.get(`${pool}/data`), "new"),
        });
      });

      it("refuses to create a dataset whose name is taken or whose parent is missing, never making the parent", async () => {
        const pool = await importedPool();
        const before = await names(pool);
        await expect(port.createDataset(`${pool}/data`)).rejects.toMatchObject({ name: "ZfsOperationFailed", reason: "exists" });
        await expect(port.createDataset(`${pool}/missing/new`)).rejects.toMatchObject({ name: "ZfsOperationFailed", reason: "not-found" });
        expect(await names(pool)).toEqual(before);
      });

      it("renames a dataset with its children and snapshots, inherited mountpoints following the new name", async () => {
        const pool = await importedPool();
        await harness.createSnapshot(`${pool}/data/child`, "kept");
        await port.renameDataset(`${pool}/data`, `${pool}/other/moved`);
        const datasets = await byName(pool);
        expect([...datasets.keys()].toSorted()).toEqual(
          [pool, `${pool}/other`, `${pool}/other/moved`, `${pool}/other/moved/child`, `${pool}/vol`].toSorted(),
        );
        const moved = datasets.get(`${pool}/other/moved`);
        expect(moved?.mountpoint).toBe(childMountpoint(datasets.get(`${pool}/other`), "moved"));
        expect(datasets.get(`${pool}/other/moved/child`)?.mountpoint).toBe(childMountpoint(moved, "child"));
        expect(moved?.mounted).toBe(true);
        const { candidates } = await port.destroy(`${pool}/other/moved/child`, { dryRun: true });
        expect(candidates).toContainEqual({ name: `${pool}/other/moved/child@kept`, type: "snapshot" });
      });

      it("refuses a rename to a taken name, under a missing parent or into another pool, changing nothing", async () => {
        const pool = await importedPool();
        const before = await names(pool);
        await expect(port.renameDataset(`${pool}/data`, `${pool}/other`)).rejects.toMatchObject({ reason: "exists" });
        await expect(port.renameDataset(`${pool}/data`, `${pool}/missing/data`)).rejects.toMatchObject({ reason: "not-found" });
        await expect(port.renameDataset(`${pool}/data`, `${pool}-elsewhere/data`)).rejects.toBeInstanceOf(ZfsOperationFailed);
        await expect(port.renameDataset(`${pool}/missing`, `${pool}/found`)).rejects.toMatchObject({ reason: "not-found" });
        expect(await names(pool)).toEqual(before);
      });

      it("previews a recursive destroy, typing each candidate, and changes nothing", async () => {
        const pool = await importedPool();
        await harness.createSnapshot(`${pool}/data/child`, "s");
        const before = await names(pool);
        const outcome = await port.destroy(`${pool}/data`, { dryRun: true });
        expect(outcome).toMatchObject({ ok: true, message: null, reclaimBytes: expect.any(Number) });
        expect(outcome.reclaimBytes).toBeGreaterThanOrEqual(0);
        expect(outcome.candidates.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
          { name: `${pool}/data`, type: "filesystem" },
          { name: `${pool}/data/child`, type: "filesystem" },
          { name: `${pool}/data/child@s`, type: "snapshot" },
        ]);
        expect(await port.destroy(`${pool}/vol`, { dryRun: true })).toMatchObject({
          ok: true,
          candidates: [{ name: `${pool}/vol`, type: "zvol" }],
        });
        expect(await names(pool)).toEqual(before);
      });

      it("destroys a dataset with everything below it, and a zvol", async () => {
        const pool = await importedPool();
        await harness.createSnapshot(`${pool}/data`, "s");
        const outcome = await port.destroy(`${pool}/data`, { dryRun: false });
        expect(outcome).toMatchObject({ ok: true, message: null });
        expect(outcome.candidates.map((candidate) => candidate.name).toSorted()).toEqual(
          [`${pool}/data`, `${pool}/data/child`, `${pool}/data@s`].toSorted(),
        );
        expect(await port.destroy(`${pool}/vol`, { dryRun: false })).toMatchObject({ ok: true });
        expect(await names(pool)).toEqual([pool, `${pool}/other`].toSorted());
      });

      it("refuses a pool's root dataset, a snapshot and an empty name before running anything", async () => {
        const pool = await importedPool();
        const before = await names(pool);
        for (const dryRun of [true, false]) {
          for (const target of [pool, `${pool}/data@s`, `${pool}//data`, "", `-r`]) {
            await expect(port.destroy(target, { dryRun })).rejects.toBeInstanceOf(InvalidDatasetTarget);
          }
        }
        expect(await names(pool)).toEqual(before);
      });

      it("answers a destroy of a missing dataset with ok false and the host's message", async () => {
        const pool = await importedPool();
        for (const dryRun of [true, false]) {
          expect(await port.destroy(`${pool}/missing`, { dryRun })).toEqual({
            candidates: [],
            reclaimBytes: 0,
            ok: false,
            message: expect.stringMatching(/\S/),
          });
        }
      });

      it("refuses to destroy a dataset a clone elsewhere depends on, never taking the clone too", async ({ skip }) => {
        const createClone = harness.createClone?.bind(harness);
        skip(createClone === undefined);
        const pool = await importedPool();
        await harness.createSnapshot(`${pool}/data`, "origin");
        await createClone!(`${pool}/data@origin`, `${pool}/other/clone`);
        const before = await names(pool);
        for (const dryRun of [true, false]) {
          const outcome = await port.destroy(`${pool}/data`, { dryRun });
          expect(outcome).toMatchObject({ ok: false, candidates: [] });
          expect(outcome.message).toMatch(/dependent clones/);
        }
        expect(await names(pool)).toEqual(before);
      });
    });

    describe("zvols: create and resize", () => {
      const MIB = 1024 * 1024;

      it("creates a thick and a sparse zvol, listed with their size and whether they are thin", async () => {
        const pool = await importedPool();
        await port.createZvol(`${pool}/data/thick`, 8 * MIB, { sparse: false });
        await port.createZvol(`${pool}/thin`, 16 * MIB, { sparse: true });
        const datasets = await byName(pool);
        expect(datasets.get(`${pool}/data/thick`)).toMatchObject({
          type: "zvol",
          mounted: false,
          mountpoint: null,
          canMount: null,
          sizeBytes: 8 * MIB,
          sparse: false,
        });
        expect(datasets.get(`${pool}/thin`)).toMatchObject({ type: "zvol", sizeBytes: 16 * MIB, sparse: true });
      });

      it("refuses a zvol whose name is taken or whose parent is missing, never making the parent", async () => {
        const pool = await importedPool();
        const before = await names(pool);
        await expect(port.createZvol(`${pool}/vol`, MIB, { sparse: true })).rejects.toMatchObject({
          name: "ZfsOperationFailed",
          reason: "exists",
        });
        await expect(port.createZvol(`${pool}/data`, MIB, { sparse: true })).rejects.toMatchObject({ reason: "exists" });
        await expect(port.createZvol(`${pool}/missing/vol`, MIB, { sparse: true })).rejects.toMatchObject({
          name: "ZfsOperationFailed",
          reason: "not-found",
        });
        expect(await names(pool)).toEqual(before);
      });

      it("refuses a size that is not a positive whole number of MiB before running anything", async () => {
        const pool = await importedPool();
        const before = await names(pool);
        for (const sizeBytes of [0, -MIB, MIB + 1, MIB / 2, Number.NaN, 1.5 * MIB]) {
          await expect(port.createZvol(`${pool}/bad`, sizeBytes, { sparse: true })).rejects.toBeInstanceOf(InvalidZvolSize);
          await expect(port.resizeZvol(`${pool}/vol`, sizeBytes)).rejects.toBeInstanceOf(InvalidZvolSize);
        }
        expect(await names(pool)).toEqual(before);
      });

      it("grows and shrinks a zvol", async () => {
        const pool = await importedPool();
        await port.createZvol(`${pool}/resized`, 8 * MIB, { sparse: true });
        const sizeOf = async () => (await byName(pool)).get(`${pool}/resized`)?.sizeBytes;
        await port.resizeZvol(`${pool}/resized`, 16 * MIB);
        expect(await sizeOf()).toBe(16 * MIB);
        await port.resizeZvol(`${pool}/resized`, 4 * MIB);
        expect(await sizeOf()).toBe(4 * MIB);
      });

      it("refuses to resize a filesystem or a missing dataset, changing nothing", async () => {
        const pool = await importedPool();
        const before = await byName(pool);
        await expect(port.resizeZvol(`${pool}/data`, MIB)).rejects.toBeInstanceOf(InvalidDatasetTarget);
        await expect(port.resizeZvol(`${pool}/missing`, MIB)).rejects.toBeInstanceOf(ZfsOperationFailed);
        expect(await byName(pool)).toEqual(before);
      });

      it("destroys a zvol with its snapshots", async () => {
        const pool = await importedPool();
        await port.createZvol(`${pool}/gone`, MIB, { sparse: true });
        await harness.createSnapshot(`${pool}/gone`, "s");
        const outcome = await port.destroy(`${pool}/gone`, { dryRun: false });
        expect(outcome).toMatchObject({ ok: true });
        expect(outcome.candidates.map((candidate) => candidate.name).toSorted()).toEqual([`${pool}/gone`, `${pool}/gone@s`]);
        expect(await names(pool)).not.toContain(`${pool}/gone`);
        expect(await port.destroy(`${pool}/gone`, { dryRun: true })).toMatchObject({ ok: false });
      });
    });

    describe("dataset properties", () => {
      const MIB = 1024 * 1024;

      it("reads a dataset's properties, each with its source and the value it would inherit", async () => {
        const pool = await importedPool();
        const datasets = await byName(pool);
        const data = datasets.get(`${pool}/data`);
        const properties = await port.getProperties(`${pool}/data`);
        const fileSystemDefault = (await port.getProperties(pool)).compression.valueIfInherited;
        expect(properties).toEqual({
          compression: { value: fileSystemDefault, source: "default", inheritedFrom: null, valueIfInherited: fileSystemDefault },
          readOnly: { value: false, source: "default", inheritedFrom: null, valueIfInherited: false },
          quotaBytes: { value: null, source: "default", inheritedFrom: null, valueIfInherited: null },
          reservationBytes: { value: null, source: "default", inheritedFrom: null, valueIfInherited: null },
          mountpoint: expect.objectContaining({ value: data?.mountpoint, valueIfInherited: childMountpoint(datasets.get(pool), "data") }),
          accessTime: { value: true, source: "default", inheritedFrom: null, valueIfInherited: true },
        });
        expect(properties.mountpoint?.source).not.toBe("local");
      });

      it("answers only compression and readOnly of a zvol", async () => {
        const pool = await importedPool();
        const properties = await port.getProperties(`${pool}/vol`);
        expect(Object.keys(properties).toSorted()).toEqual(["compression", "readOnly"]);
        expect(properties.readOnly).toEqual({ value: false, source: "default", inheritedFrom: null, valueIfInherited: false });
      });

      it("gives a pool's root dataset the file system's defaults as its values if inherited", async () => {
        const pool = await importedPool();
        const properties = await port.getProperties(pool);
        // The pool's root keeps the file system's default compression, which differs between OpenZFS versions.
        expect(properties.compression.source).toBe("default");
        expect(properties).toMatchObject({
          compression: { valueIfInherited: properties.compression.value, inheritedFrom: null },
          readOnly: { valueIfInherited: false, inheritedFrom: null },
          quotaBytes: { valueIfInherited: null },
          mountpoint: { valueIfInherited: `/${pool}`, inheritedFrom: null },
          accessTime: { valueIfInherited: true, inheritedFrom: null },
        });
        expect(Object.values(properties).every((reading) => reading.source !== "inherited")).toBe(true);
      });

      it("sets each property on a dataset, which its child inherits where ZFS inherits, and inherits it again", async () => {
        const pool = await importedPool();
        const data = `${pool}/data`;
        const fileSystemDefault = (await port.getProperties(pool)).compression.valueIfInherited;
        await port.setProperties(data, {
          compression: "lz4",
          readOnly: true,
          quotaBytes: 64 * MIB,
          reservationBytes: 16 * MIB,
          accessTime: false,
        });
        const set = await port.getProperties(data);
        expect(set).toMatchObject({
          compression: { value: "lz4", source: "local", valueIfInherited: fileSystemDefault },
          readOnly: { value: true, source: "local" },
          quotaBytes: { value: 64 * MIB, source: "local" },
          reservationBytes: { value: 16 * MIB, source: "local" },
          accessTime: { value: false, source: "local" },
        });
        expect(await port.getProperties(`${data}/child`)).toMatchObject({
          compression: { value: "lz4", source: "inherited", inheritedFrom: data, valueIfInherited: "lz4" },
          readOnly: { value: true, source: "inherited", inheritedFrom: data },
          quotaBytes: { value: null, valueIfInherited: null },
          accessTime: { value: false, source: "inherited", inheritedFrom: data },
        });
        expect((await byName(pool)).get(data)).toMatchObject({ compression: "lz4", quotaBytes: 64 * MIB, readOnly: true });

        await port.setProperties(data, { quotaBytes: null, reservationBytes: null });
        expect(await port.getProperties(data)).toMatchObject({ quotaBytes: { value: null }, reservationBytes: { value: null } });
        const inheritAll: DatasetPropertyChanges = {
          compression: "inherit",
          readOnly: "inherit",
          quotaBytes: "inherit",
          reservationBytes: "inherit",
          accessTime: "inherit",
        };
        await port.setProperties(data, { quotaBytes: 32 * MIB });
        await port.setProperties(data, inheritAll);
        expect(await port.getProperties(data)).toMatchObject({
          compression: { value: fileSystemDefault, source: "default" },
          readOnly: { value: false, source: "default" },
          quotaBytes: { value: null },
          reservationBytes: { value: null },
          accessTime: { value: true, source: "default" },
        });
      });

      it("moves a dataset's mountpoint with the children that inherit it, sets it to none, and inherits it again", async () => {
        const pool = await importedPool();
        const data = `${pool}/data`;
        const elsewhere = childMountpoint((await byName(pool)).get(pool), "elsewhere");
        await port.setProperties(data, { mountpoint: elsewhere });
        let datasets = await byName(pool);
        expect(datasets.get(data)).toMatchObject({ mountpoint: elsewhere, mounted: true });
        expect(datasets.get(`${data}/child`)).toMatchObject({ mountpoint: `${elsewhere}/child`, mounted: true });
        expect(await port.getProperties(`${data}/child`)).toMatchObject({
          mountpoint: { value: `${elsewhere}/child`, source: "inherited", inheritedFrom: data, valueIfInherited: `${elsewhere}/child` },
        });

        await port.setProperties(data, { mountpoint: null });
        datasets = await byName(pool);
        expect(datasets.get(data)).toMatchObject({ mountpoint: null, mounted: false });
        expect(datasets.get(`${data}/child`)).toMatchObject({ mountpoint: null, mounted: false });
        expect((await port.getProperties(data)).mountpoint).toMatchObject({ value: null, source: "local" });

        await port.setProperties(data, { mountpoint: "inherit" });
        datasets = await byName(pool);
        expect(datasets.get(data)).toMatchObject({ mountpoint: childMountpoint(datasets.get(pool), "data"), mounted: true });
        expect(datasets.get(`${data}/child`)?.mountpoint).toBe(childMountpoint(datasets.get(data), "child"));
      });

      it("sets and inherits a zvol's compression and readOnly", async () => {
        const pool = await importedPool();
        await port.setProperties(`${pool}/vol`, { compression: "zstd", readOnly: true });
        expect(await port.getProperties(`${pool}/vol`)).toMatchObject({
          compression: { value: "zstd", source: "local" },
          readOnly: { value: true, source: "local" },
        });
        await port.setProperties(`${pool}/vol`, { compression: "inherit", readOnly: "inherit" });
        expect(await port.getProperties(`${pool}/vol`)).toMatchObject({
          compression: { source: "default" },
          readOnly: { source: "default" },
        });
      });

      it("refuses a zvol's Dataset-only properties, legacy and a relative mountpoint, changing nothing", async () => {
        const pool = await importedPool();
        const before = await port.getProperties(`${pool}/vol`);
        for (const changes of [
          { quotaBytes: 8 * MIB, compression: "lz4" },
          { mountpoint: "/srv/vol" },
          { reservationBytes: null },
          { accessTime: false },
        ]) {
          await expect(port.setProperties(`${pool}/vol`, changes)).rejects.toBeInstanceOf(InvalidDatasetProperty);
        }
        expect(await port.getProperties(`${pool}/vol`)).toEqual(before);
        const data = await port.getProperties(`${pool}/data`);
        await expect(port.setProperties(`${pool}/data`, { mountpoint: "legacy" })).rejects.toBeInstanceOf(InvalidDatasetProperty);
        await expect(port.setProperties(`${pool}/data`, { mountpoint: "relative/path" })).rejects.toBeInstanceOf(InvalidDatasetProperty);
        expect(await port.getProperties(`${pool}/data`)).toEqual(data);
      });

      it("creates a dataset with properties set, an inherited one left inherited", async () => {
        const pool = await importedPool();
        const created = `${pool}/data/new`;
        await port.createDataset(created, { compression: "zstd", quotaBytes: 32 * MIB, accessTime: false, mountpoint: "inherit" });
        const datasets = await byName(pool);
        expect(datasets.get(created)).toMatchObject({ mounted: true, mountpoint: childMountpoint(datasets.get(`${pool}/data`), "new") });
        expect(await port.getProperties(created)).toMatchObject({
          compression: { value: "zstd", source: "local" },
          quotaBytes: { value: 32 * MIB, source: "local" },
          accessTime: { value: false, source: "local" },
          readOnly: { value: false, source: "default" },
        });
        expect((await port.getProperties(created)).mountpoint?.source).not.toBe("local");
        await expect(port.createDataset(`${pool}/data/other`, { mountpoint: "legacy" })).rejects.toBeInstanceOf(InvalidDatasetProperty);
        expect(await names(pool)).not.toContain(`${pool}/data/other`);
      });

      it("fails to read or set the properties of a dataset that does not exist", async () => {
        const pool = await importedPool();
        await expect(port.getProperties(`${pool}/missing`)).rejects.toMatchObject({ reason: "not-found" });
        await expect(port.setProperties(`${pool}/missing`, { readOnly: true })).rejects.toMatchObject({ reason: "not-found" });
      });

      it("offers compression algorithms besides off", () => {
        expect(port.compressionAlgorithms().length).toBeGreaterThan(0);
        expect(port.compressionAlgorithms()).not.toContain("off");
      });
    });

    it("reads an imported pool's status: online, one member with its vdev GUID, no errors", async () => {
      const pool = await importedPool();
      const status = await port.poolStatus(pool);
      expect(status).toMatchObject({ state: "online", scan: null, dataErrors: 0 });
      expect(status.members).toEqual([
        {
          vdevGuid: expect.stringMatching(/^\d+$/),
          device: expect.any(String),
          state: "online",
          readErrors: 0,
          writeErrors: 0,
          checksumErrors: 0,
          replacing: null,
        },
      ]);
      // The listing's members, from the labels, have the same vdev GUIDs; file-backed pools list none.
      const imported = (await port.listImportedPools()).find((candidate) => candidate.name === pool);
      const listed = imported?.members.map((member) => member.vdevGuid);
      expect(listed).toEqual(harness.listsMembers ? status.members.map((member) => member.vdevGuid) : []);
    });

    // A scrub of a tiny pool may finish at once, so each check takes either state.
    it("starts and stops a scrub, each twice without failing", async () => {
      const pool = await importedPool();
      await port.startScrub(pool);
      await port.startScrub(pool);
      const started = (await port.poolStatus(pool)).scan;
      expect(started?.kind).toBe("scrub");
      expect(["running", "finished"]).toContain(started?.state);
      await port.stopScrub(pool);
      await port.stopScrub(pool);
      const stopped = (await port.poolStatus(pool)).scan;
      expect(stopped?.kind).toBe("scrub");
      expect(["canceled", "finished"]).toContain(stopped?.state);
      expect(stopped?.finishedAt).toEqual(expect.any(String));
    });

    it("reads no status of, and scrubs no, pool that isn't imported", async () => {
      const pool = await harness.createExportedPool();
      await expect(port.poolStatus(pool.name)).rejects.toMatchObject({ reason: "not-found" });
      await expect(port.startScrub(pool.name)).rejects.toMatchObject({ reason: "not-found" });
      await expect(port.stopScrub(pool.name)).rejects.toMatchObject({ reason: "not-found" });
      await expect(port.poolStatus(pool.name)).rejects.toBeInstanceOf(ZfsOperationFailed);
    });

    it.each(INVALID_DEVICE_REFS)("refuses to clear the labels of %j", async (device) => {
      await expect(port.clearLabels(device)).rejects.toBeInstanceOf(InvalidBlockDevice);
    });

    it.each(INVALID_DEVICE_REFS)("refuses to read the label of %j", async (device) => {
      await expect(port.readDeviceLabel(device)).rejects.toBeInstanceOf(InvalidBlockDevice);
    });

    it("clears the labels of a stable device path", async ({ skip }) => {
      const labelledDevice = harness.labelledDevice?.bind(harness);
      skip(labelledDevice === undefined);
      await expect(port.clearLabels(await labelledDevice!())).resolves.toBeUndefined();
    });

    describe("create and destroy a pool", () => {
      it("creates a Single pool on a blank device, lz4 and no atime on its root, and destroys it", async ({ skip }) => {
        const blankDevice = harness.blankDevice?.bind(harness);
        skip(blankDevice === undefined);
        const { device, poolName } = await blankDevice!();
        const created = await port.createPool({ name: poolName, layout: "single", devices: [device] });
        expect(created).toMatchObject({ name: poolName, guid: expect.stringMatching(/^\d+$/), health: "ONLINE", layout: "single" });
        expect(created.members.length).toBeLessThanOrEqual(1);
        for (const member of created.members) expect(member.partitionUuid === null).toBe(member.wholeDisk);
        expect(await port.listImportedPools()).toContainEqual(expect.objectContaining({ name: poolName, guid: created.guid }));
        expect((await port.listDatasets(poolName)).map((dataset) => dataset.name)).toEqual([poolName]);
        const properties = await port.getProperties(poolName);
        expect(properties.compression).toMatchObject({ value: "lz4", source: "local" });
        expect(properties.accessTime).toMatchObject({ value: false, source: "local" });

        await port.destroyPool(poolName);
        expect((await port.listImportedPools()).map((pool) => pool.name)).not.toContain(poolName);
        expect((await port.listImportablePools()).map((pool) => pool.name)).not.toContain(poolName);
      });

      it("refuses a device a pool is on, and a name a pool has, never forcing", async ({ skip }) => {
        const blankDevice = harness.blankDevice?.bind(harness);
        skip(blankDevice === undefined);
        const first = await blankDevice!();
        const second = await blankDevice!();
        await port.createPool({ name: first.poolName, layout: "single", devices: [first.device] });
        await expect(port.createPool({ name: second.poolName, layout: "single", devices: [first.device] })).rejects.toBeInstanceOf(
          ZfsOperationFailed,
        );
        await expect(port.createPool({ name: first.poolName, layout: "single", devices: [second.device] })).rejects.toMatchObject({
          name: "ZfsOperationFailed",
          reason: "exists",
        });
        expect((await port.listImportedPools()).map((pool) => pool.name)).not.toContain(second.poolName);
        await port.destroyPool(first.poolName);
      });

      it.each(INVALID_NEW_POOL_NAMES)("refuses to create a pool named %j before running anything", async (poolName) => {
        const device = "/dev/disk/by-partuuid/3f2a5c1e-9b7d-4e0a-8c6f-1d2e3f4a5b6c";
        await expect(port.createPool({ name: poolName, layout: "single", devices: [device] })).rejects.toBeInstanceOf(InvalidPoolName);
      });

      it.each(INVALID_DEVICE_REFS)("refuses to create a pool on %j before running anything", async (device) => {
        await expect(port.createPool({ name: "fresh", layout: "single", devices: [device] })).rejects.toBeInstanceOf(InvalidBlockDevice);
      });

      it.each(INVALID_EXISTING_POOL_NAMES)("refuses to destroy a pool named %j before running anything", async (poolName) => {
        await expect(port.destroyPool(poolName)).rejects.toBeInstanceOf(InvalidPoolName);
      });

      it("fails to destroy a pool that isn't imported, leaving it importable", async () => {
        const pool = await harness.createExportedPool();
        await expect(port.destroyPool(pool.name)).rejects.toMatchObject({ name: "ZfsOperationFailed", reason: "not-found" });
        expect((await port.listImportablePools()).map((importable) => importable.guid)).toContain(pool.guid);
      });
    });

    describe("attach and replace a mirror device", () => {
      it("attaches a second device to a Single pool, making a two-way mirror that resilvers onto it", async ({ skip }) => {
        const blankDevice = harness.blankDevice?.bind(harness);
        skip(blankDevice === undefined);
        const { poolName, leafGuid } = await singlePool(blankDevice!);
        const { device } = await blankDevice!();
        const { vdevGuid } = await port.attachMirrorDevice(poolName, leafGuid, device);
        expect(vdevGuid).toMatch(/^\d+$/);
        expect(vdevGuid).not.toBe(leafGuid);
        const status = await port.poolStatus(poolName);
        expect(status.members.map((member) => member.vdevGuid).toSorted()).toEqual([leafGuid, vdevGuid].toSorted());
        expect(status.members.every((member) => member.replacing === null && member.device !== null)).toBe(true);
        // A tiny pool may resilver at once.
        expect(status.scan).toMatchObject({ kind: "resilver", state: expect.stringMatching(/^(running|finished)$/) });
        const imported = (await port.listImportedPools()).find((pool) => pool.name === poolName);
        expect(imported).toMatchObject({ layout: "mirror", absentMembers: [] });
        await port.destroyPool(poolName);
      });

      it("replaces a present side: the new leaf joins it, which leaves once the resilver ends", async ({ skip }) => {
        const blankDevice = harness.blankDevice?.bind(harness);
        skip(blankDevice === undefined);
        const { poolName, leafGuid } = await singlePool(blankDevice!);
        const side = await port.attachMirrorDevice(poolName, leafGuid, (await blankDevice!()).device);
        const { vdevGuid } = await port.replaceMirrorDevice(poolName, side.vdevGuid, (await blankDevice!()).device);
        expect(vdevGuid).toMatch(/^\d+$/);
        expect([leafGuid, side.vdevGuid]).not.toContain(vdevGuid);
        const added = await memberOf(poolName, vdevGuid);
        expect(added).toMatchObject({ device: expect.any(String) });
        // Running, the old and new leaf are marked; finished, the old one is gone.
        const old = await memberOf(poolName, side.vdevGuid);
        expect(old === undefined ? added?.replacing === null : old.replacing === "old" && added?.replacing === "new").toBe(true);
        expect(await memberOf(poolName, leafGuid)).toMatchObject({ replacing: null });
        expect((await port.listImportedPools()).find((pool) => pool.name === poolName)?.layout).toBe("mirror");
        await port.destroyPool(poolName);
      });

      it("replaces a missing side, named by the vdev GUID it had", async ({ skip }) => {
        const blankDevice = harness.blankDevice?.bind(harness);
        const createMissingSide = harness.createExportedMirrorPoolMissingSide?.bind(harness);
        skip(blankDevice === undefined || createMissingSide === undefined);
        const pool = await createMissingSide!();
        await port.importPool(pool.guid);
        const { vdevGuid } = await port.replaceMirrorDevice(pool.name, pool.absentVdevGuid, (await blankDevice!()).device);
        expect(vdevGuid).not.toBe(pool.absentVdevGuid);
        expect(await memberOf(pool.name, vdevGuid)).toMatchObject({ device: expect.any(String), state: "online" });
        const old = await memberOf(pool.name, pool.absentVdevGuid);
        // Running, the old leaf is shown with no device; finished, it is gone.
        expect(old === undefined || (old.device === null && old.replacing === "old")).toBe(true);
        const imported = (await port.listImportedPools()).find((candidate) => candidate.name === pool.name);
        expect(imported).toMatchObject({ layout: "mirror", absentMembers: [] });
        await port.destroyPool(pool.name);
      });

      it("fails on a pool that isn't imported, and on a leaf the pool doesn't have", async ({ skip }) => {
        const blankDevice = harness.blankDevice?.bind(harness);
        skip(blankDevice === undefined);
        const exported = await harness.createExportedPool();
        const { device } = await blankDevice!();
        await expect(port.attachMirrorDevice(exported.name, "1234", device)).rejects.toMatchObject({ reason: "not-found" });
        await expect(port.replaceMirrorDevice(exported.name, "1234", device)).rejects.toMatchObject({ reason: "not-found" });
        const { poolName } = await singlePool(blankDevice!);
        await expect(port.attachMirrorDevice(poolName, "1234", device)).rejects.toBeInstanceOf(ZfsOperationFailed);
        await expect(port.replaceMirrorDevice(poolName, "1234", device)).rejects.toBeInstanceOf(ZfsOperationFailed);
        expect((await port.poolStatus(poolName)).members).toHaveLength(1);
        await port.destroyPool(poolName);
      });

      const ref = "/dev/disk/by-partuuid/3f2a5c1e-9b7d-4e0a-8c6f-1d2e3f4a5b6c";

      it.each(INVALID_MEMBER_REFS)("refuses to attach to or replace the member %j before running anything", async (member) => {
        await expect(port.attachMirrorDevice("vault", member, ref)).rejects.toBeInstanceOf(InvalidBlockDevice);
        await expect(port.replaceMirrorDevice("vault", member, ref)).rejects.toBeInstanceOf(InvalidBlockDevice);
      });

      it.each(INVALID_DEVICE_REFS)("refuses to attach or replace with %j before running anything", async (device) => {
        await expect(port.attachMirrorDevice("vault", "1234", device)).rejects.toBeInstanceOf(InvalidBlockDevice);
        await expect(port.replaceMirrorDevice("vault", "1234", device)).rejects.toBeInstanceOf(InvalidBlockDevice);
      });

      it.each(INVALID_EXISTING_POOL_NAMES)("refuses to attach to or replace in a pool named %j before running anything", async (pool) => {
        await expect(port.attachMirrorDevice(pool, "1234", ref)).rejects.toBeInstanceOf(InvalidPoolName);
        await expect(port.replaceMirrorDevice(pool, "1234", ref)).rejects.toBeInstanceOf(InvalidPoolName);
      });
    });

    it("gives its partitions a GPT type GUID", () => {
      expect(port.partitionType).toMatch(GUID);
    });
  });
}
