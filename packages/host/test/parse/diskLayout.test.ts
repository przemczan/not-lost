import { describe, expect, it } from "vitest";
import { parseLsblkLayout, parseWipefsSignatures, partitionNumber } from "../../src/real/parse/diskLayout.ts";
import { readFixture } from "../support/fixture.ts";

describe("parseLsblkLayout", () => {
  it("reads a blank disk as no table and no partition", () => {
    expect(parseLsblkLayout(readFixture("lsblk/blank.txt"), "sdb")).toEqual({ sizeBytes: 1000204886016, tableType: null, partitions: [] });
  });

  it("reads a GPT's partitions in number order, ids lower case and types upper case, and skips a holder", () => {
    expect(parseLsblkLayout(readFixture("lsblk/gpt-zfs-ext4.txt"), "sdb")).toEqual({
      sizeBytes: 1000204886016,
      tableType: "gpt",
      partitions: [
        {
          device: "sdb1",
          number: 1,
          uuid: "7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917",
          typeGuid: "6A898CC3-1DD2-11B2-99A6-080020736631",
          sizeBytes: 800000000000,
          fileSystem: "zfs_member",
          label: "vault",
        },
        {
          device: "sdb2",
          number: 2,
          uuid: "0b5e1a7c-24d3-4f6e-9a81-5c7d3e2f1a90",
          typeGuid: "0FC63DAF-8483-4772-8E79-3D69D8477DE4",
          sizeBytes: 200000000000,
          fileSystem: "ext4",
          label: "photos",
        },
      ],
    });
  });

  it("reads a loop device's p-numbered partitions", () => {
    const layout = parseLsblkLayout(readFixture("lsblk/loop-partitioned.txt"), "loop0");
    expect(layout).toMatchObject({ sizeBytes: 67108864, tableType: "gpt" });
    expect(layout.partitions).toEqual([
      expect.objectContaining({ device: "loop0p1", number: 1, sizeBytes: 65011712, fileSystem: null, label: null }),
    ]);
  });

  it("reads sizes printed as strings by util-linux before 2.33, and an MBR", () => {
    const layout = parseLsblkLayout(readFixture("lsblk/old-util-linux-strings.txt"), "sdc");
    expect(layout).toMatchObject({ sizeBytes: 500107862016, tableType: "dos" });
    expect(layout.partitions).toEqual([
      expect.objectContaining({ number: 1, sizeBytes: 500106813440, fileSystem: "ext4", label: "backup" }),
    ]);
  });

  it("reads a whole-disk pool's partition 1 and its reserved partition 9, recorded on the NAS", () => {
    const layout = parseLsblkLayout(readFixture("lsblk/nas-whole-disk-pool.txt"), "sdb");
    expect(layout).toMatchObject({ sizeBytes: 16000900661248, tableType: "gpt" });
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
    expect(layout).toMatchObject({ sizeBytes: 123983626240, tableType: "gpt" });
    expect(layout.partitions.map(({ number, uuid, sizeBytes, label }) => ({ number, uuid, sizeBytes, label }))).toEqual([
      { number: 1, uuid: "d3350ca1-6aed-4fe6-8829-b6eca30ead97", sizeBytes: 59999518720, label: "accept-a" },
      { number: 2, uuid: "fea75610-cfdf-41d5-a3ed-1dc4df0226bd", sizeBytes: 58999177216, label: "accept-b" },
      { number: 3, uuid: "a2cb7aa5-e427-4894-b40f-e75a217fc6e9", sizeBytes: 4983864832, label: "accept-c" },
    ]);
  });

  it("gives a table type other than GPT or MBR as none", () => {
    const output = JSON.stringify({ blockdevices: [{ name: "sdb", size: 1024, pttype: "atari" }] });
    expect(parseLsblkLayout(output, "sdb").tableType).toBeNull();
  });

  it("fails on output that does not list the disk, is not JSON or has no size", () => {
    expect(() => parseLsblkLayout(readFixture("lsblk/blank.txt"), "sdc")).toThrow("did not list sdc");
    expect(() => parseLsblkLayout("NAME SIZE\nsdb 1T\n", "sdb")).toThrow("Cannot parse lsblk output");
    expect(() => parseLsblkLayout(JSON.stringify({ blockdevices: [{ name: "sdb", size: "1T" }] }), "sdb")).toThrow("no size");
    expect(() => parseLsblkLayout(JSON.stringify({ blockdevices: [{ name: "sdb", size: -1 }] }), "sdb")).toThrow("no size");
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
