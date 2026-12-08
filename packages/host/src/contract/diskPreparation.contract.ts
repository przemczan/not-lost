import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiskPreparationFailed, InvalidBlockDevice } from "../errors.ts";
import {
  MIB,
  type DiskPreparationPort,
  type NewPartition,
  type NewPartitionInFreeSpace,
  type Partition,
} from "../ports/diskPreparation.ts";
import type { DeviceRef } from "../ports/fileSystem.ts";
import { ZFS_PARTITION_TYPE as ZFS_TYPE } from "../ports/zfs.ts";

export interface DiskPreparationHarness {
  readonly port: DiskPreparationPort;
  /** Whether the port takes `loop<n>` names, as the opt-in loop-device tests build it. */
  readonly acceptsLoopDevices: boolean;
  /** A disk with nothing on it, by kernel name. */
  addBlankDisk(sizeBytes: number): Promise<string>;
  /** A disk with a GPT of two partitions, by kernel name. */
  addUsedDisk(sizeBytes: number): Promise<string>;
  /** A disk with a GPT of these partitions, numbered from 1, each at its start, by kernel name. */
  addDiskWithPartitions(sizeBytes: number, partitions: readonly { startBytes: number; sizeBytes: number }[]): Promise<string>;
  /** A disk with an MBR holding one partition from 1 MiB, by kernel name. */
  addMbrDisk(sizeBytes: number): Promise<string>;
  /** A disk with nothing on it and no `/dev/disk/by-id/usb-…` link, by kernel name. */
  addDiskWithoutUsbLink(sizeBytes: number): Promise<string>;
  /** The `usb-` link a disk `addBlankDisk` added has, as `wholeDiskRef` answers it; null when its disks have none. */
  usbLinkOf(disk: string): DeviceRef | null;
  cleanup(): Promise<void>;
}

const LINUX_DATA_TYPE = "0FC63DAF-8483-4772-8E79-3D69D8477DE4";
const GIB = 1024 * MIB;
const LOWER_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UPPER_GUID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/;
const SMALL_DISK_BYTES = 64 * MIB;
const LARGE_DISK_BYTES = 4 * GIB;
const at = (startBytes: number, sizeBytes: number) => ({ startBytes, sizeBytes });
const shapeOf = ({ number, uuid, startBytes, sizeBytes }: Partition) => ({ number, uuid, startBytes, sizeBytes });
const BLANK = { logicalSectorBytes: 512, tableType: null, partitions: [], freeSpaces: [], signatures: [] };

export function describeDiskPreparationContract(name: string, makeHarness: () => Promise<DiskPreparationHarness>): void {
  describe(`DiskPreparationPort contract: ${name}`, () => {
    let harness: DiskPreparationHarness;
    let port: DiskPreparationPort;
    beforeEach(async () => {
      harness = await makeHarness();
      port = harness.port;
    });
    afterEach(async () => {
      await harness.cleanup();
    });

    it("reads a blank disk as empty", async () => {
      const disk = await harness.addBlankDisk(SMALL_DISK_BYTES);
      expect(await port.readLayout(disk)).toEqual({ sizeBytes: SMALL_DISK_BYTES, ...BLANK });
    });

    it("reads a used disk's GPT, partitions and signatures", async () => {
      const disk = await harness.addUsedDisk(SMALL_DISK_BYTES);
      const layout = await port.readLayout(disk);
      expect(layout.sizeBytes).toBe(SMALL_DISK_BYTES);
      expect(layout.tableType).toBe("gpt");
      expect(layout.partitions.map((partition) => partition.number)).toEqual([1, 2]);
      for (const partition of layout.partitions) {
        expect(partition.uuid).toMatch(LOWER_GUID);
        expect(partition.typeGuid).toMatch(UPPER_GUID);
        expect(partition.sizeBytes).toBeGreaterThan(0);
      }
      expect(new Set(layout.partitions.map((partition) => partition.uuid)).size).toBe(2);
      expect(layout.signatures).toEqual(
        expect.arrayContaining([
          { device: disk, type: "gpt" },
          { device: disk, type: "PMBR" },
        ]),
      );
    });

    it("wipes a used disk until nothing is left on it", async () => {
      const disk = await harness.addUsedDisk(SMALL_DISK_BYTES);
      await port.wipe(disk);
      expect(await port.readLayout(disk)).toEqual({ sizeBytes: SMALL_DISK_BYTES, ...BLANK });
    });

    it("writes a GPT with each partition's number and unique id", async () => {
      const disk = await harness.addBlankDisk(LARGE_DISK_BYTES);
      const written = await port.writePartitionTable(disk, [
        { sizeBytes: GIB, typeGuid: ZFS_TYPE },
        { sizeBytes: "rest", typeGuid: LINUX_DATA_TYPE.toLowerCase() },
      ]);
      expect(written.map((partition) => partition.number)).toEqual([1, 2]);
      expect(written.map((partition) => partition.typeGuid)).toEqual([ZFS_TYPE, LINUX_DATA_TYPE]);
      for (const partition of written) expect(partition.uuid).toMatch(LOWER_GUID);
      expect(written[0]?.uuid).not.toBe(written[1]?.uuid);
      expect(written[0]?.sizeBytes).toBe(GIB);
      expect(written[1]?.sizeBytes).toBeGreaterThan(0);
      // The first MiB is the alignment gap before partition 1; the backup GPT takes some of the end.
      expect(GIB + (written[1]?.sizeBytes ?? 0)).toBeLessThan(LARGE_DISK_BYTES - MIB);

      const layout = await port.readLayout(disk);
      expect(layout.tableType).toBe("gpt");
      expect(layout.partitions).toEqual(written);
    });

    it("refuses to write over a used disk and changes nothing", async () => {
      const disk = await harness.addUsedDisk(SMALL_DISK_BYTES);
      const before = await port.readLayout(disk);
      const failure = await port.writePartitionTable(disk, [{ sizeBytes: "rest", typeGuid: ZFS_TYPE }]).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(DiskPreparationFailed);
      expect(failure).toMatchObject({ disk, reason: "not-empty" });
      expect(await port.readLayout(disk)).toEqual(before);
    });

    const invalidPartitions: [string, NewPartition[]][] = [
      ["no partition", []],
      ["17 partitions", Array.from({ length: 17 }, () => ({ sizeBytes: MIB, typeGuid: ZFS_TYPE }))],
      [
        "the rest before the last",
        [
          { sizeBytes: "rest", typeGuid: ZFS_TYPE },
          { sizeBytes: MIB, typeGuid: ZFS_TYPE },
        ],
      ],
      ["a size that is not whole MiB", [{ sizeBytes: MIB + 512, typeGuid: ZFS_TYPE }]],
      ["a type that is not a GUID", [{ sizeBytes: "rest", typeGuid: "zfs" }]],
      ["more than the disk holds", [{ sizeBytes: SMALL_DISK_BYTES, typeGuid: ZFS_TYPE }]],
      [
        "no room left for the rest",
        [
          { sizeBytes: SMALL_DISK_BYTES - 2 * MIB, typeGuid: ZFS_TYPE },
          { sizeBytes: "rest", typeGuid: ZFS_TYPE },
        ],
      ],
    ];
    it.each(invalidPartitions)("refuses %s and writes nothing", async (_, partitions) => {
      const disk = await harness.addBlankDisk(SMALL_DISK_BYTES);
      const failure = await port.writePartitionTable(disk, partitions).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(DiskPreparationFailed);
      expect(failure).toMatchObject({ disk, reason: "invalid-partitions" });
      expect(await port.readLayout(disk)).toMatchObject({ tableType: null, partitions: [], signatures: [] });
    });

    describe("addPartition", () => {
      it("reads a GPT's gap at the end as a free space from the first whole MiB after the last partition", async () => {
        const disk = await harness.addDiskWithPartitions(LARGE_DISK_BYTES, [at(MIB, GIB)]);
        const layout = await port.readLayout(disk);
        expect(layout.logicalSectorBytes).toBe(512);
        expect(layout.partitions.map(({ number, startBytes, sizeBytes }) => ({ number, startBytes, sizeBytes }))).toEqual([
          { number: 1, startBytes: MIB, sizeBytes: GIB },
        ]);
        // The last MiB is the backup GPT's.
        expect(layout.freeSpaces).toEqual([at(GIB + MIB, LARGE_DISK_BYTES - GIB - 2 * MIB)]);
      });

      it("writes a partition into a gap at the end, the next number, and leaves the one before as it was", async () => {
        const disk = await harness.addDiskWithPartitions(LARGE_DISK_BYTES, [at(MIB, GIB)]);
        const before = await port.readLayout(disk);
        const added = await port.addPartition(disk, { startBytes: GIB + MIB, sizeBytes: GIB, typeGuid: ZFS_TYPE.toLowerCase() });
        expect(added).toMatchObject({ number: 2, typeGuid: ZFS_TYPE, startBytes: GIB + MIB, sizeBytes: GIB, fileSystem: null });
        expect(added.uuid).toMatch(LOWER_GUID);

        const after = await port.readLayout(disk);
        expect(after.partitions.map(shapeOf)).toEqual([...before.partitions.map(shapeOf), shapeOf(added)]);
        expect(after.freeSpaces).toEqual([at(2 * GIB + MIB, LARGE_DISK_BYTES - 2 * GIB - 2 * MIB)]);
      });

      it("writes the rest of a gap between two partitions and changes neither", async () => {
        const disk = await harness.addDiskWithPartitions(LARGE_DISK_BYTES, [at(MIB, GIB), at(2 * GIB, GIB)]);
        const before = await port.readLayout(disk);
        expect(before.freeSpaces[0]).toEqual(at(GIB + MIB, GIB - MIB));
        const added = await port.addPartition(disk, { startBytes: GIB + MIB, sizeBytes: "rest", typeGuid: ZFS_TYPE });
        expect(added).toMatchObject({ number: 3, startBytes: GIB + MIB, sizeBytes: GIB - MIB });

        const after = await port.readLayout(disk);
        expect(after.partitions.filter((partition) => partition.number !== 3).map(shapeOf)).toEqual(before.partitions.map(shapeOf));
        expect(after.freeSpaces).toEqual([at(3 * GIB, LARGE_DISK_BYTES - 3 * GIB - MIB)]);
      });

      const refused: [string, Omit<NewPartitionInFreeSpace, "typeGuid">][] = [
        ["a start that isn't a free space's own", { startBytes: GIB + 2 * MIB, sizeBytes: GIB }],
        ["a start inside a partition", { startBytes: 2 * MIB, sizeBytes: GIB }],
        ["a size under 64 MiB", { startBytes: GIB + MIB, sizeBytes: 63 * MIB }],
        ["a size that isn't whole MiB", { startBytes: GIB + MIB, sizeBytes: GIB + 4096 }],
        ["a size bigger than the free space", { startBytes: GIB + MIB, sizeBytes: LARGE_DISK_BYTES - GIB - MIB }],
      ];
      it.each(refused)("refuses %s and writes nothing", async (_, asked) => {
        const disk = await harness.addDiskWithPartitions(LARGE_DISK_BYTES, [at(MIB, GIB)]);
        const before = await port.readLayout(disk);
        const failure = await port.addPartition(disk, { ...asked, typeGuid: ZFS_TYPE }).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(DiskPreparationFailed);
        expect(failure).toMatchObject({ disk, reason: "invalid-partitions" });
        expect(await port.readLayout(disk)).toEqual(before);
      });

      it("offers an MBR disk no free space, refuses to add to it and writes nothing", async () => {
        const disk = await harness.addMbrDisk(LARGE_DISK_BYTES);
        const before = await port.readLayout(disk);
        expect(before).toMatchObject({ tableType: "dos", freeSpaces: [] });
        const failure = await port
          .addPartition(disk, { startBytes: GIB, sizeBytes: GIB, typeGuid: ZFS_TYPE })
          .catch((error: unknown) => error);
        expect(failure).toMatchObject({ disk, reason: "invalid-partitions" });
        expect(await port.readLayout(disk)).toEqual(before);
      });

      it("refuses a blank disk, which has no GPT", async () => {
        const disk = await harness.addBlankDisk(SMALL_DISK_BYTES);
        await expect(port.addPartition(disk, { startBytes: MIB, sizeBytes: "rest", typeGuid: ZFS_TYPE })).rejects.toMatchObject({
          reason: "invalid-partitions",
        });
        expect(await port.readLayout(disk)).toEqual({ sizeBytes: SMALL_DISK_BYTES, ...BLANK });
      });
    });

    it("answers not-found for a disk that is not there", async () => {
      await expect(port.readLayout("sdzz")).rejects.toMatchObject({ name: "DiskPreparationFailed", reason: "not-found" });
    });

    it("answers a whole disk's usb by-id link as its stable path", async ({ skip }) => {
      const disk = await harness.addBlankDisk(SMALL_DISK_BYTES);
      const expected = harness.usbLinkOf(disk);
      skip(expected === null);
      const ref = await port.wholeDiskRef(disk);
      expect(ref).toBe(expected);
      expect(ref).toMatch(/^\/dev\/disk\/by-id\/usb-[^/]+$/);
    });

    it("answers not-found for a disk with no usb by-id link, and one that is not there", async () => {
      const disk = await harness.addDiskWithoutUsbLink(SMALL_DISK_BYTES);
      await expect(port.wholeDiskRef(disk)).rejects.toMatchObject({ name: "DiskPreparationFailed", disk, reason: "not-found" });
      await expect(port.wholeDiskRef("sdzz")).rejects.toMatchObject({ name: "DiskPreparationFailed", reason: "not-found" });
    });

    const invalidNames = ["sdb1", "/dev/sdb", "../sda", "nvme0n1", "", "sdB"];
    it.each(invalidNames)("refuses the disk name %j before running anything", async (disk) => {
      await expect(port.readLayout(disk)).rejects.toBeInstanceOf(InvalidBlockDevice);
      await expect(port.wholeDiskRef(disk)).rejects.toBeInstanceOf(InvalidBlockDevice);
      await expect(port.wipe(disk)).rejects.toBeInstanceOf(InvalidBlockDevice);
      await expect(port.writePartitionTable(disk, [{ sizeBytes: "rest", typeGuid: ZFS_TYPE }])).rejects.toBeInstanceOf(InvalidBlockDevice);
      await expect(port.addPartition(disk, { startBytes: MIB, sizeBytes: "rest", typeGuid: ZFS_TYPE })).rejects.toBeInstanceOf(
        InvalidBlockDevice,
      );
    });

    it("refuses a loop device unless built for the loop-device tests", async ({ skip }) => {
      // A port that takes loop names would really wipe `loop0` here.
      skip(harness.acceptsLoopDevices);
      await expect(port.readLayout("loop0")).rejects.toBeInstanceOf(InvalidBlockDevice);
      await expect(port.wipe("loop0")).rejects.toBeInstanceOf(InvalidBlockDevice);
    });
  });
}
