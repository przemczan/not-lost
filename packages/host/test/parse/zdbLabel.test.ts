import { describe, expect, it } from "vitest";
import { absentMirrorChildren, layoutFromLabel, parseZdbLabel, type LabelVdev, type ZfsLabel } from "../../src/real/parse/zdbLabel.ts";
import { readFixture } from "../support/fixture.ts";

function label(name: string): ZfsLabel {
  const parsed = parseZdbLabel(readFixture(`zdb/${name}`));
  if (parsed === null) throw new Error(`${name} has no label`);
  return parsed;
}

const plain = { hasAuxiliaryVdevs: false };

describe("parseZdbLabel", () => {
  it("reads the pool, the leaf's own GUID and whole_disk, and the top-level vdev of a single disk", () => {
    expect(label("label-single-whole-disk.txt")).toEqual({
      poolName: "backup",
      poolGuid: "12345678901234567890",
      state: "exported",
      vdevGuid: "3456789012345678901",
      vdevChildren: 1,
      wholeDisk: true,
      topLevel: {
        type: "disk",
        guid: "3456789012345678901",
        path: "/dev/disk/by-id/usb-WD_Elements_25A3_575831314135-0:0-part1",
        wholeDisk: true,
        isLog: false,
        children: [],
      },
    });
  });

  it("reads a mirror's children in order, and the leaf's whole_disk from its own child", () => {
    const parsed = label("label-mirror-partitions.txt");
    expect(parsed).toMatchObject({ poolName: "vault", poolGuid: "9876543210987654321", vdevGuid: "222333444555666777", wholeDisk: false });
    expect(parsed.topLevel.type).toBe("mirror");
    expect(parsed.topLevel.children).toEqual([
      {
        type: "disk",
        guid: "111222333444555666",
        path: "/dev/disk/by-partuuid/7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917",
        wholeDisk: false,
        isLog: false,
        children: [],
      },
      {
        type: "disk",
        guid: "222333444555666777",
        path: "/dev/disk/by-partuuid/0c9b8a7d-6e5f-4a3b-9c2d-1e0f2a3b4c5d",
        wholeDisk: false,
        isLog: false,
        children: [],
      },
    ]);
  });

  it("reads the label's pool state, any state but active, exported and destroyed, or none, as other", () => {
    const text = readFixture("zdb/nas-partition-single.txt");
    expect(parseZdbLabel(text.replace("state: 0", "state: 1"))?.state).toBe("exported");
    expect(parseZdbLabel(text.replace("state: 0", "state: 3"))?.state).toBe("other");
    expect(parseZdbLabel(text.replace("    state: 0\n", ""))?.state).toBe("other");
    expect(label("label-log.txt").state).toBe("active");
  });

  it("reads only the first label when each of the four is printed", () => {
    expect(label("label-four-labels.txt")).toMatchObject({
      poolName: "old",
      poolGuid: "3141592653589793238",
      vdevGuid: "2718281828459045235",
      wholeDisk: false,
    });
  });

  it("reads the next label when the first is damaged", () => {
    const damagedFirst = readFixture("zdb/label-single-whole-disk.txt").replace(
      /LABEL 0\n-+\n/,
      "LABEL 0\n------------------------------------\nfailed to unpack label 0\n------------------------------------\nLABEL 1\n------------------------------------\n",
    );
    expect(parseZdbLabel(damagedFirst)).toMatchObject({ poolName: "backup", vdevGuid: "3456789012345678901", wholeDisk: true });
  });

  it("finds no label on a device zdb can't unpack, nor in a spare's, which names no pool", () => {
    expect(parseZdbLabel(readFixture("zdb/label-none.txt"))).toBeNull();
    expect(parseZdbLabel(readFixture("zdb/label-spare.txt"))).toBeNull();
    expect(parseZdbLabel("")).toBeNull();
  });

  it("marks a log device", () => {
    expect(label("label-log.txt")).toMatchObject({ vdevChildren: 2, topLevel: { isLog: true } });
  });

  describe("on labels recorded on the NAS", () => {
    it("reads a whole-disk pool's label from its partition 1, whole_disk set", () => {
      expect(label("nas-whole-disk-pool-partition.txt")).toEqual({
        poolName: "external-backup",
        poolGuid: "3032090019527456019",
        state: "active",
        vdevGuid: "14683171593281509298",
        vdevChildren: 1,
        wholeDisk: true,
        topLevel: {
          type: "disk",
          guid: "14683171593281509298",
          path: "/dev/disk/by-id/usb-WDC_WUH_721816ALE6L4_000000000000-0:0-part1",
          wholeDisk: true,
          isLog: false,
          children: [],
        },
      });
    });

    it("reads a pool Prepare a disk made on a partition, named by its partition UUID", () => {
      expect(label("nas-partition-single.txt")).toMatchObject({
        poolName: "accept-b",
        poolGuid: "8695454736328299250",
        state: "active",
        vdevGuid: "8181961632506193830",
        wholeDisk: false,
        topLevel: { type: "disk", path: "/dev/disk/by-partuuid/fea75610-cfdf-41d5-a3ed-1dc4df0226bd", wholeDisk: false },
      });
    });

    it("reads a destroyed pool's label, which keeps its name and GUID", () => {
      expect(label("nas-partition-destroyed.txt")).toMatchObject({
        poolName: "accept-b",
        poolGuid: "8695454736328299250",
        state: "destroyed",
        wholeDisk: false,
      });
    });

    it("reads the last partition's damaged label 2 off a partitioned disk's whole device, which zdb fails on and readLabel skips", () => {
      // zdb exits 1 here, so ZfsFileSystem never parses it; a pool GUID check guards the partitions it reads next.
      expect(label("nas-partitioned-disk-device.txt")).toMatchObject({ poolName: "accept-c", wholeDisk: false });
    });
  });
});

describe("layoutFromLabel", () => {
  it("is single for one leaf top-level vdev", () => {
    expect(layoutFromLabel(label("label-single-whole-disk.txt"), plain)).toBe("single");
  });

  it("is mirror for one two-way mirror", () => {
    expect(layoutFromLabel(label("label-mirror-partitions.txt"), plain)).toBe("mirror");
  });

  it.each([
    ["a raidz", "label-raidz.txt"],
    ["a stripe over two disks", "label-stripe.txt"],
    ["a log device", "label-log.txt"],
  ])("is other for %s", (_, fixture) => {
    expect(layoutFromLabel(label(fixture), plain)).toBe("other");
  });

  it("is other for a pool with cache or spare devices, which the data devices' labels don't name", () => {
    expect(layoutFromLabel(label("label-mirror-partitions.txt"), { hasAuxiliaryVdevs: true })).toBe("other");
    expect(layoutFromLabel(label("label-single-whole-disk.txt"), { hasAuxiliaryVdevs: true })).toBe("other");
  });

  it("is other for a three-way mirror, and for a side being replaced that isn't a replacing vdev of leaves", () => {
    const mirror = label("label-mirror-partitions.txt");
    const leaf: LabelVdev = { type: "disk", guid: "9", path: null, wholeDisk: false, isLog: false, children: [] };
    const threeWay = { ...mirror, topLevel: { ...mirror.topLevel, children: [...mirror.topLevel.children, leaf] } };
    const withSide = (side: LabelVdev) => ({
      ...mirror,
      topLevel: { ...mirror.topLevel, children: [mirror.topLevel.children[0] ?? leaf, side] },
    });
    expect(layoutFromLabel(threeWay, plain)).toBe("other");
    expect(layoutFromLabel(withSide({ ...leaf, type: "replacing", children: [leaf] }), plain)).toBe("other");
    expect(layoutFromLabel(withSide({ ...leaf, type: "spare", children: [leaf, leaf] }), plain)).toBe("other");
  });

  it("is mirror for a two-way mirror whose side is being replaced, its replacing vdev holding the old and new leaf", () => {
    const parsed = label("label-mirror-replacing.txt");
    expect(parsed).toMatchObject({ poolName: "vault", vdevGuid: "333444555666777888", wholeDisk: false });
    const replacing = parsed.topLevel.children[1];
    expect(replacing).toMatchObject({ type: "replacing", guid: "4040404040404040404" });
    expect(replacing?.children.map((child) => [child.type, child.guid])).toEqual([
      ["disk", "222333444555666777"],
      ["disk", "333444555666777888"],
    ]);
    expect(layoutFromLabel(parsed, plain)).toBe("mirror");
    expect(layoutFromLabel(parsed, { hasAuxiliaryVdevs: true })).toBe("other");
  });

  it("is other for a Single pool's leaf being replaced, a top-level replacing vdev", () => {
    const single = label("label-single-whole-disk.txt");
    const leaf = { ...single.topLevel };
    expect(layoutFromLabel({ ...single, topLevel: { ...leaf, type: "replacing", children: [leaf, { ...leaf, guid: "9" }] } }, plain)).toBe(
      "other",
    );
  });
});

describe("absentMirrorChildren", () => {
  it("lists the side of a mirror no label was read of, which the present side's label still names", () => {
    const parsed = label("label-mirror-one-side-missing.txt");
    expect(parsed.vdevGuid).toBe("111222333444555666");
    expect(parsed.topLevel.children.map((child) => child.guid)).toEqual(["111222333444555666", "222333444555666777"]);
    expect(absentMirrorChildren(parsed, new Set([parsed.vdevGuid]))).toEqual(["222333444555666777"]);
  });

  it("lists none when both sides are present, nor for a top-level vdev that is not a mirror", () => {
    expect(absentMirrorChildren(label("label-mirror-partitions.txt"), new Set(["111222333444555666", "222333444555666777"]))).toEqual([]);
    expect(absentMirrorChildren(label("label-single-whole-disk.txt"), new Set())).toEqual([]);
    expect(absentMirrorChildren(label("label-raidz.txt"), new Set())).toEqual([]);
  });

  it("lists none for a side being replaced whose old leaf is missing, as its new leaf is present", () => {
    const parsed = label("label-mirror-replacing.txt");
    expect(absentMirrorChildren(parsed, new Set(["111222333444555666", "333444555666777888"]))).toEqual([]);
  });

  it("takes a child that is not a leaf as present when a leaf below it is", () => {
    const mirror = label("label-mirror-partitions.txt");
    const leaf = { type: "disk", guid: "9", path: null, wholeDisk: false, isLog: false, children: [] };
    const replacing = {
      ...mirror,
      topLevel: {
        ...mirror.topLevel,
        children: [mirror.topLevel.children[0] ?? leaf, { ...leaf, guid: "8", type: "replacing", children: [leaf] }],
      },
    };
    expect(absentMirrorChildren(replacing, new Set(["111222333444555666", "9"]))).toEqual([]);
    expect(absentMirrorChildren(replacing, new Set(["111222333444555666"]))).toEqual(["8"]);
  });
});
