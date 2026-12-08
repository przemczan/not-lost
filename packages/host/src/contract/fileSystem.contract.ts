import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InvalidBlockDevice, InvalidDatasetTarget, PoolInUseElsewhere, ZfsOperationFailed } from "../errors.ts";
import type { Dataset, DeviceRef, FileSystemPort } from "../ports/fileSystem.ts";

export interface FileSystemHarness {
  readonly port: FileSystemPort;
  /**
   * A new pool on one device, exported, with the root dataset, the filesystems `data`, `data/child` and `other`, and
   * the zvol `vol`. Names are unique per call.
   */
  createExportedPool(): Promise<{ name: string; guid: string }>;
  /** A new exported two-way mirror. Absent when the host cannot make one. */
  createExportedMirrorPool?(): Promise<{ name: string; guid: string }>;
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
        // A Whole disk's member has no Partition; a Partition's has its unique id.
        partitionUuid: member.wholeDisk ? member.partitionUuid === null : typeof member.partitionUuid === "string",
      }));
      expect(shapes).toEqual(shapes.map(() => ({ vdevGuid: true, disk: true, partitionUuid: true })));
      await port.importPool(pool.guid);
      const imported = (await port.listImportedPools()).find((candidate) => candidate.guid === pool.guid);
      expect(imported?.layout).toBe(importable?.layout);
      expect(imported?.members).toEqual(importable?.members);
    });

    it("lists a two-way mirror as a mirror", async ({ skip }) => {
      const createExportedMirrorPool = harness.createExportedMirrorPool?.bind(harness);
      skip(createExportedMirrorPool === undefined);
      const pool = await createExportedMirrorPool!();
      const importable = (await port.listImportablePools()).find((candidate) => candidate.guid === pool.guid);
      expect(importable?.layout).toBe("mirror");
      expect(importable?.members).toHaveLength(harness.listsMembers ? 2 : 0);
      expect(new Set(importable?.members.map((member) => member.vdevGuid)).size).toBe(importable?.members.length);
      await port.importPool(pool.guid);
      expect((await port.listImportedPools()).find((candidate) => candidate.guid === pool.guid)?.layout).toBe("mirror");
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
      });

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

    it("clears the labels of a stable device path", async ({ skip }) => {
      const labelledDevice = harness.labelledDevice?.bind(harness);
      skip(labelledDevice === undefined);
      await expect(port.clearLabels(await labelledDevice!())).resolves.toBeUndefined();
    });

    it("gives its partitions a GPT type GUID", () => {
      expect(port.partitionType).toMatch(GUID);
    });
  });
}
