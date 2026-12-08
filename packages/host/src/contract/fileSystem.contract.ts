import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InvalidBlockDevice, PoolInUseElsewhere, ZfsOperationFailed } from "../errors.ts";
import type { DeviceRef, FileSystemPort } from "../ports/fileSystem.ts";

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
      });

      await port.unmountDataset(`${pool}/data/child`);
      await port.unmountDataset(`${pool}/data`);
      expect(await mountedState()).toBe(false);
      await port.mountDataset(`${pool}/data`);
      expect(await mountedState()).toBe(true);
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
