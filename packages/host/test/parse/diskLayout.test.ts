import { describe, expect, it } from "vitest";
import { MIB, freeSpacesOf, partitionDeviceName } from "../../src/ports/diskPreparation.ts";
import { parseLsblkLayout, parseWipefsSignatures, partitionNumber } from "../../src/real/parse/diskLayout.ts";
import { readFixture } from "../support/fixture.ts";

describe("parseLsblkLayout", () => {
  it("reads a blank disk as no table and no partition", () => {
    expect(parseLsblkLayout(readFixture("lsblk/blank.txt"), "sdb")).toEqual({
      sizeBytes: 1000204886016,
      logicalSectorBytes: 512,
      tableType: null,
      partitions: [],
      freeSpaces: [],
    });
  });

  it("reads a GPT's partitions in number order, ids lower case and types upper case, and skips a holder", () => {
    expect(parseLsblkLayout(readFixture("lsblk/gpt-zfs-ext4.txt"), "sdb")).toEqual({
      sizeBytes: 1000204886016,
      logicalSectorBytes: 512,
      tableType: "gpt",
      partitions: [
        {
          device: "sdb1",
          number: 1,
          uuid: "7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917",
          typeGuid: "6A898CC3-1DD2-11B2-99A6-080020736631",
          startBytes: MIB,
          sizeBytes: 800000000000,
          fileSystem: "zfs_member",
          label: "vault",
        },
        {
          device: "sdb2",
          number: 2,
          uuid: "0b5e1a7c-24d3-4f6e-9a81-5c7d3e2f1a90",
          typeGuid: "0FC63DAF-8483-4772-8E79-3D69D8477DE4",
          startBytes: 1562502048 * 512,
          sizeBytes: 200000000000,
          fileSystem: "ext4",
          label: "photos",
        },
      ],
      // From partition 2's end, rounded up to a MiB, to the backup GPT's MiB.
      freeSpaces: [{ startBytes: 953676 * MIB, sizeBytes: 192 * MIB }],
    });
  });

  it("reads a loop device's p-numbered partitions", () => {
    const layout = parseLsblkLayout(readFixture("lsblk/loop-partitioned.txt"), "loop0");
    expect(layout).toMatchObject({ sizeBytes: 67108864, tableType: "gpt" });
    expect(layout.partitions).toEqual([
      expect.objectContaining({ device: "loop0p1", number: 1, sizeBytes: 65011712, fileSystem: null, label: null }),
    ]);
  });

  it("reads numbers printed as strings by util-linux before 2.33, and an MBR, which has no free space", () => {
    const layout = parseLsblkLayout(readFixture("lsblk/old-util-linux-strings.txt"), "sdc");
    expect(layout).toMatchObject({ sizeBytes: 500107862016, logicalSectorBytes: 512, tableType: "dos", freeSpaces: [] });
    expect(layout.partitions).toEqual([
      expect.objectContaining({ number: 1, startBytes: MIB, sizeBytes: 500106813440, fileSystem: "ext4", label: "backup" }),
    ]);
  });

  it("gives no free space for an MBR's gaps", () => {
    const output = JSON.stringify({
      blockdevices: [
        {
          name: "sdc",
          size: 1000 * MIB,
          pttype: "dos",
          "log-sec": 512,
          children: [{ name: "sdc1", size: 100 * MIB, start: 2048 }],
        },
      ],
    });
    expect(parseLsblkLayout(output, "sdc").freeSpaces).toEqual([]);
  });

  it("reads a gap between partitions and one before the backup GPT as free spaces", () => {
    const layout = parseLsblkLayout(readFixture("lsblk/gaps-between-and-at-end.txt"), "sdb");
    expect(layout.partitions.map(({ number, startBytes, sizeBytes }) => ({ number, startBytes, sizeBytes }))).toEqual([
      { number: 1, startBytes: MIB, sizeBytes: 57220 * MIB },
      { number: 3, startBytes: 113487 * MIB, sizeBytes: 4096 * MIB },
    ]);
    expect(layout.freeSpaces).toEqual([
      { startBytes: 57221 * MIB, sizeBytes: 56266 * MIB },
      { startBytes: 117583 * MIB, sizeBytes: 656 * MIB },
    ]);
  });

  it("reads a disk's 4096-byte logical sectors, with START still in 512-byte sectors", () => {
    const layout = parseLsblkLayout(readFixture("lsblk/4k-sector-disk.txt"), "sdc");
    expect(layout).toMatchObject({ sizeBytes: 4000787030016, logicalSectorBytes: 4096, tableType: "gpt" });
    expect(layout.partitions).toEqual([expect.objectContaining({ number: 1, startBytes: MIB, sizeBytes: 1024 * 1024 * MIB })]);
    expect(layout.freeSpaces).toEqual([{ startBytes: 1048577 * MIB, sizeBytes: 2766869 * MIB }]);
  });

  it("reads a whole-disk pool's partition 1 and its reserved partition 9, recorded on the NAS", () => {
    const layout = parseLsblkLayout(readFixture("lsblk/nas-whole-disk-pool.txt"), "sdb");
    // The 1 MiB left after partition 9 is the backup GPT's: no free space.
    expect(layout).toMatchObject({ sizeBytes: 16000900661248, tableType: "gpt", freeSpaces: [] });
    expect(layout.partitions).toEqual([
      expect.objectContaining({ device: "sdb1", number: 1, sizeBytes: 16000890175488, fileSystem: "zfs_member", label: "external-backup" }),
      expect.objectContaining({
        device: "sdb9",
        number: 9,
        sizeBytes: 8388608,
        typeGuid: "6A945A3B-1DD2-11B2-99A6-080020736631",
        fileSystem: null,
      }),
    ]);
  });

  it("reads the three partitions Prepare a disk wrote, recorded on the NAS", () => {
    const layout = parseLsblkLayout(readFixture("lsblk/nas-three-partitions.txt"), "sdb");
    // Partition 3 took the rest, up to the backup GPT: no free space.
    expect(layout).toMatchObject({ sizeBytes: 123983626240, tableType: "gpt", freeSpaces: [] });
    expect(
      layout.partitions.map(({ number, uuid, startBytes, sizeBytes, label }) => ({ number, uuid, startBytes, sizeBytes, label })),
    ).toEqual([
      { number: 1, uuid: "d3350ca1-6aed-4fe6-8829-b6eca30ead97", startBytes: MIB, sizeBytes: 59999518720, label: "accept-a" },
      { number: 2, uuid: "fea75610-cfdf-41d5-a3ed-1dc4df0226bd", startBytes: 57221 * MIB, sizeBytes: 58999177216, label: "accept-b" },
      { number: 3, uuid: "a2cb7aa5-e427-4894-b40f-e75a217fc6e9", startBytes: 113487 * MIB, sizeBytes: 4983864832, label: "accept-c" },
    ]);
  });

  it("gives a table type other than GPT or MBR as none", () => {
    const output = JSON.stringify({ blockdevices: [{ name: "sdb", size: 1024, pttype: "atari", "log-sec": 512 }] });
    expect(parseLsblkLayout(output, "sdb").tableType).toBeNull();
  });

  it("fails on output that does not list the disk, is not JSON or has no size", () => {
    expect(() => parseLsblkLayout(readFixture("lsblk/blank.txt"), "sdc")).toThrow("did not list sdc");
    expect(() => parseLsblkLayout("NAME SIZE\nsdb 1T\n", "sdb")).toThrow("Cannot parse lsblk output");
    expect(() => parseLsblkLayout(JSON.stringify({ blockdevices: [{ name: "sdb", size: "1T" }] }), "sdb")).toThrow("no size");
    expect(() => parseLsblkLayout(JSON.stringify({ blockdevices: [{ name: "sdb", size: -1 }] }), "sdb")).toThrow("no size");
  });

  it("fails on a disk without its logical sector size and a partition without its start", () => {
    expect(() => parseLsblkLayout(JSON.stringify({ blockdevices: [{ name: "sdb", size: 1024 }] }), "sdb")).toThrow(
      "no logical sector size",
    );
    expect(() => parseLsblkLayout(JSON.stringify({ blockdevices: [{ name: "sdb", size: 1024, "log-sec": 0 }] }), "sdb")).toThrow(
      "no logical sector size",
    );
    const noStart = { name: "sdb", size: 1024, "log-sec": 512, pttype: "gpt", children: [{ name: "sdb1", size: 512, start: null }] };
    expect(() => parseLsblkLayout(JSON.stringify({ blockdevices: [noStart] }), "sdb")).toThrow("gave sdb1 no start sector");
  });
});

describe("freeSpacesOf", () => {
  const GIB = 1024 * MIB;

  it("offers a blank disk from its first MiB to its last but one", () => {
    expect(freeSpacesOf(10 * GIB, [])).toEqual([{ startBytes: MIB, sizeBytes: 10 * GIB - 2 * MIB }]);
  });

  it("rounds a gap's start up and its end down to whole MiB", () => {
    const partitions = [
      { startBytes: MIB, sizeBytes: GIB + 512 },
      { startBytes: 2 * GIB - 4096, sizeBytes: GIB },
    ];
    expect(freeSpacesOf(4 * GIB, partitions)).toEqual([
      { startBytes: GIB + 2 * MIB, sizeBytes: GIB - 3 * MIB },
      { startBytes: 3 * GIB, sizeBytes: GIB - MIB },
    ]);
  });

  it("never offers the first or the last MiB, whatever the disk's size", () => {
    expect(freeSpacesOf(100 * MIB + 4096, [])).toEqual([{ startBytes: MIB, sizeBytes: 98 * MIB }]);
    expect(freeSpacesOf(GIB, [{ startBytes: 34 * 512, sizeBytes: 100 * MIB }])).toEqual([
      { startBytes: 101 * MIB, sizeBytes: GIB - 102 * MIB },
    ]);
  });

  it("drops a gap under 64 MiB and keeps one of exactly 64 MiB", () => {
    const partitions = [
      { startBytes: MIB, sizeBytes: 100 * MIB },
      { startBytes: 164 * MIB, sizeBytes: 100 * MIB },
      { startBytes: 328 * MIB, sizeBytes: 100 * MIB },
    ];
    // 63 MiB between the first two, 64 MiB between the last two, 62 MiB before the backup GPT's MiB.
    expect(freeSpacesOf(491 * MIB, partitions)).toEqual([{ startBytes: 264 * MIB, sizeBytes: 64 * MIB }]);
  });

  it("takes partitions in any order, and overlapping ones as one", () => {
    const partitions = [
      { startBytes: 500 * MIB, sizeBytes: 100 * MIB },
      { startBytes: MIB, sizeBytes: 300 * MIB },
      { startBytes: 200 * MIB, sizeBytes: 50 * MIB },
      { startBytes: 550 * MIB, sizeBytes: 100 * MIB },
    ];
    expect(freeSpacesOf(GIB, partitions)).toEqual([
      { startBytes: 301 * MIB, sizeBytes: 199 * MIB },
      { startBytes: 650 * MIB, sizeBytes: GIB - 651 * MIB },
    ]);
  });

  it("offers nothing past a partition that runs into the backup GPT's MiB", () => {
    expect(freeSpacesOf(GIB, [{ startBytes: MIB, sizeBytes: GIB - MIB }])).toEqual([]);
  });
});

describe("partitionNumber", () => {
  it.each([
    ["sdb", "sdb1", 1],
    ["sdb", "sdb12", 12],
    ["loop0", "loop0p1", 1],
    ["sdb", "sdb", null],
    ["sdb", "sdbp1", null],
    ["loop0", "loop01", null],
    ["sdb", "sdc1", null],
    ["sdb", "sdb0", null],
    ["sdb", "sdba", null],
  ])("of disk %s for %s is %s", (disk, name, expected) => {
    expect(partitionNumber(disk, name)).toBe(expected);
  });
});

describe("partitionDeviceName", () => {
  it.each([
    ["sdb", 1, "sdb1"],
    ["sdb", 12, "sdb12"],
    ["loop0", 1, "loop0p1"],
  ])("of disk %s, partition %s, is %s", (disk, number, expected) => {
    expect(partitionDeviceName(disk, number)).toBe(expected);
    expect(partitionNumber(disk, expected)).toBe(number);
  });
});

describe("parseWipefsSignatures", () => {
  it("lists a GPT disk's primary and backup headers and the protective MBR", () => {
    expect(parseWipefsSignatures(readFixture("wipefs/disk-gpt.txt"), "sdb")).toEqual([
      { device: "sdb", type: "gpt" },
      { device: "sdb", type: "gpt" },
      { device: "sdb", type: "PMBR" },
    ]);
  });

  it("lists the same three signatures on a partitioned flash drive, recorded on the NAS", () => {
    expect(parseWipefsSignatures(readFixture("wipefs/nas-disk-gpt.txt"), "sdb")).toEqual([
      { device: "sdb", type: "gpt" },
      { device: "sdb", type: "gpt" },
      { device: "sdb", type: "PMBR" },
    ]);
  });

  it("lists a ZFS member's labels on the partition it was asked about", () => {
    expect(parseWipefsSignatures(readFixture("wipefs/partition-zfs-member.txt"), "sdb1")).toEqual([
      { device: "sdb1", type: "zfs_member" },
      { device: "sdb1", type: "zfs_member" },
    ]);
  });

  it("reads no output as no signature", () => {
    expect(readFixture("wipefs/nothing.txt").trim()).toBe("");
    expect(parseWipefsSignatures(readFixture("wipefs/nothing.txt"), "sdb")).toEqual([]);
  });

  it("fails on output without a signatures list or a type", () => {
    expect(() => parseWipefsSignatures("{}", "sdb")).toThrow("no signatures list");
    expect(() => parseWipefsSignatures(JSON.stringify({ signatures: [{ device: "sdb", offset: "0x200" }] }), "sdb")).toThrow(
      "without a type",
    );
    expect(() => parseWipefsSignatures("DEVICE OFFSET TYPE", "sdb")).toThrow("Cannot parse wipefs output");
  });
});
