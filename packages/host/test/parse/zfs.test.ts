import { describe, expect, it } from "vitest";
import { isSupportedZfsVersion } from "../../src/ports/zfs.ts";
import {
  defaultCompression,
  destroyCandidateTypesArgv,
  getPropertiesArgv,
  parseDatasetDestroyPlan,
  parseDatasets,
  parseDestroyPlan,
  parseDestroyReclaim,
  parseHolds,
  parseProperties,
  parseSnapshots,
  parseZfsVersion,
} from "../../src/real/parse/zfs.ts";
import { classifyZfsFailure, zfsFailureMessage } from "../../src/real/parse/zfsErrors.ts";
import { readFixture } from "../support/fixture.ts";

describe("parseDatasets", () => {
  it("reads type, mounted, mountpoint, canmount, encryption, exact used and available bytes, compression, quota and readonly", () => {
    expect(parseDatasets(readFixture("zfs/list-datasets.txt"))).toEqual([
      {
        name: "tank",
        type: "filesystem",
        mounted: true,
        mountpoint: "/tank",
        canMount: "on",
        encrypted: false,
        ...space(13958914048),
        ...properties("lz4"),
      },
      {
        name: "tank/archive",
        type: "filesystem",
        mounted: false,
        mountpoint: "/tank/archive",
        canMount: "noauto",
        encrypted: false,
        ...space(98304),
        ...properties("zstd", 1073741824, true),
      },
      {
        name: "tank/vault",
        type: "filesystem",
        mounted: true,
        mountpoint: "/tank/vault",
        canMount: "on",
        encrypted: true,
        ...space(5368709120),
        ...properties("lz4"),
      },
      {
        name: "tank/legacy",
        type: "filesystem",
        mounted: false,
        mountpoint: null,
        canMount: "on",
        encrypted: false,
        ...space(24576),
        ...properties("gzip-9"),
      },
      {
        name: "tank/container",
        type: "filesystem",
        mounted: false,
        mountpoint: null,
        canMount: "off",
        encrypted: false,
        ...space(49152, 1073741824),
        ...properties("off"),
      },
      {
        name: "tank/vm",
        type: "zvol",
        mounted: false,
        mountpoint: null,
        canMount: null,
        encrypted: false,
        ...space(8589934592, 19327352832),
        ...properties("lz4", null, true),
        sizeBytes: 8589934592,
        sparse: false,
      },
      {
        name: "tank/thin",
        type: "zvol",
        mounted: false,
        mountpoint: null,
        canMount: null,
        encrypted: false,
        ...space(12288, 19327352832),
        ...properties("zstd"),
        sizeBytes: 21474836480,
        sparse: true,
      },
    ]);
  });

  it("refuses an unknown type, a filesystem without canmount, a row without every column, and readonly not on or off", () => {
    expect(() => parseDatasets(datasetRow("tank/s\tsnapshot\t-\t-\t-\toff\t0\t0"))).toThrow(/Unknown dataset type/);
    expect(() => parseDatasets(datasetRow("tank\tfilesystem\tyes\t/tank\t-\toff\t0\t0"))).toThrow(/Unknown canmount/);
    expect(() => parseDatasets("tank\tfilesystem\tyes\t/tank\ton\toff\t0\t0\n")).toThrow(/Expected 13/);
    expect(() => parseDatasets(datasetRow("tank\tfilesystem\tyes\t/tank\ton\toff\t1.5G\t0"))).toThrow(/Not a number/);
    expect(() => parseDatasets("tank\tfilesystem\tyes\t/tank\ton\toff\t0\t0\tlz4\t0\t-\t-\t-\n")).toThrow(/Not on or off/);
  });
});

describe("parseProperties", () => {
  it("reads a dataset's properties, each with its source and its parent's value, the mountpoint followed down", () => {
    expect(parseProperties(readFixture("zfs/get-properties-dataset.txt"), "tank/data/child", null)).toEqual({
      compression: { value: "lz4", source: "inherited", inheritedFrom: "tank/data", valueIfInherited: "lz4" },
      readOnly: { value: true, source: "local", inheritedFrom: null, valueIfInherited: false },
      // ZFS never inherits a quota or a reservation: without its own, a dataset has none.
      quotaBytes: { value: 10737418240, source: "local", inheritedFrom: null, valueIfInherited: null },
      reservationBytes: { value: null, source: "default", inheritedFrom: null, valueIfInherited: null },
      mountpoint: { value: "/srv/data/child", source: "inherited", inheritedFrom: "tank/data", valueIfInherited: "/srv/data/child" },
      accessTime: { value: false, source: "inherited", inheritedFrom: "tank/data", valueIfInherited: false },
    });
  });

  it("answers only compression and readOnly of a zvol, a received value as its own", () => {
    expect(parseProperties(readFixture("zfs/get-properties-zvol.txt"), "tank/vm", null)).toEqual({
      compression: { value: "zstd", source: "local", inheritedFrom: null, valueIfInherited: "lz4" },
      readOnly: { value: false, source: "default", inheritedFrom: null, valueIfInherited: false },
    });
  });

  it("gives a pool's root dataset OpenZFS's defaults as its values if inherited", () => {
    expect(parseProperties(readFixture("zfs/get-properties-root.txt"), "tank", "off")).toEqual({
      compression: { value: "lz4", source: "local", inheritedFrom: null, valueIfInherited: "off" },
      readOnly: { value: false, source: "default", inheritedFrom: null, valueIfInherited: false },
      quotaBytes: { value: null, source: "default", inheritedFrom: null, valueIfInherited: null },
      reservationBytes: { value: null, source: "default", inheritedFrom: null, valueIfInherited: null },
      mountpoint: { value: "/mnt/tank", source: "local", inheritedFrom: null, valueIfInherited: "/tank" },
      // A temporary value (a mount option) is the dataset's own.
      accessTime: { value: false, source: "local", inheritedFrom: null, valueIfInherited: true },
    });
  });

  it("gives a pool's root dataset the default compression it is given, and refuses a root without one", () => {
    const root = readFixture("zfs/get-properties-root.txt");
    expect(parseProperties(root, "tank", "on").compression).toMatchObject({ value: "lz4", valueIfInherited: "on" });
    expect(() => parseProperties(root, "tank", null)).toThrow(/needs the default compression/);
  });

  it("reads none and legacy mountpoints as none, followed down as none, and a - source as default", () => {
    const output = [
      "tank/a/b\ttype\tfilesystem\t-",
      "tank/a/b\tcompression\toff\t-",
      "tank/a/b\treadonly\toff\tdefault",
      "tank/a/b\tquota\tnone\tdefault",
      "tank/a/b\treservation\t0\tdefault",
      "tank/a/b\tmountpoint\tlegacy\tlocal",
      "tank/a/b\tatime\ton\tdefault",
      "tank/a\ttype\tfilesystem\t-",
      "tank/a\tcompression\toff\tdefault",
      "tank/a\treadonly\toff\tdefault",
      "tank/a\tatime\ton\tdefault",
      "tank/a\tmountpoint\tnone\tlocal",
    ].join("\n");
    expect(parseProperties(output, "tank/a/b", null)).toMatchObject({
      compression: { source: "default" },
      quotaBytes: { value: null },
      mountpoint: { value: null, source: "local", valueIfInherited: null },
    });
  });

  it("refuses output without the dataset, its parent or a property, and an unknown source", () => {
    const root = readFixture("zfs/get-properties-root.txt");
    expect(() => parseProperties(root, "tank/data", null)).toThrow(/No properties of tank\/data/);
    expect(() => parseProperties(readFixture("zfs/get-properties-dataset.txt"), "tank/data/child/x", null)).toThrow(/No properties/);
    expect(() => parseProperties(root.replace(/^tank\tatime.*$/m, ""), "tank", "off")).toThrow(/No atime of tank/);
    expect(() => parseProperties(root.replace("off\ttemporary", "off\tsomewhere"), "tank", "off")).toThrow(/Unknown property source/);
  });

  it("reads the dataset and its parent in one zfs get, and a pool's root alone", () => {
    const get = ["zfs", "get", "-Hp", "-o", "name,property,value,source", "type,compression,readonly,quota,reservation,mountpoint,atime"];
    expect(getPropertiesArgv("tank/data/child")).toEqual([...get, "tank/data/child", "tank/data"]);
    expect(getPropertiesArgv("tank")).toEqual([...get, "tank"]);
  });
});

describe("parseDatasetDestroyPlan", () => {
  it("types each candidate of a recursive dry run from the listing, a name with @ as a snapshot", () => {
    expect(parseDatasetDestroyPlan(readFixture("zfs/destroy-r-nvp.txt"), readFixture("zfs/list-destroy-types.txt"))).toEqual({
      candidates: [
        { name: "tank/data/child@notlost-auto-20260101T000000Z", type: "snapshot" },
        { name: "tank/data/child", type: "filesystem" },
        { name: "tank/data/disk@autosnap_2026-01-01_00:00:00_daily", type: "snapshot" },
        { name: "tank/data/disk", type: "zvol" },
        { name: "tank/data@notlost-auto-20260101T000000Z", type: "snapshot" },
        { name: "tank/data", type: "filesystem" },
      ],
      reclaimBytes: 5368721408,
    });
  });

  it("refuses a dataset the listing doesn't have, and leaves out a bookmark", () => {
    expect(() => parseDatasetDestroyPlan("destroy\ttank/data/new\nreclaim\t0\n", "tank/data\tfilesystem\n")).toThrow(/No type listed/);
    expect(parseDatasetDestroyPlan("destroy\ttank/data#mark\ndestroy\ttank/data\nreclaim\t0\n", "tank/data\tfilesystem\n")).toEqual({
      candidates: [{ name: "tank/data", type: "filesystem" }],
      reclaimBytes: 0,
    });
  });

  it("lists the filesystems and volumes below the target, by name and type", () => {
    expect(destroyCandidateTypesArgv("tank/data")).toEqual([
      "zfs",
      "list",
      "-Hp",
      "-r",
      "-t",
      "filesystem,volume",
      "-o",
      "name,type",
      "tank/data",
    ]);
  });
});

describe("parseSnapshots", () => {
  it("reads exact bytes, hold count and the label", () => {
    expect(parseSnapshots(readFixture("zfs/list-snapshots.txt"))).toEqual([
      {
        fullName: "tank@notlost-auto-20260101T000000Z",
        dataset: "tank",
        name: "notlost-auto-20260101T000000Z",
        createdAtEpochSeconds: 1767225600,
        usedBytes: 0,
        referencedBytes: 98304,
        holdCount: 0,
        label: null,
      },
      expect.objectContaining({ dataset: "tank/data", usedBytes: 12288, referencedBytes: 5368709120, label: null }),
      expect.objectContaining({ name: "notlost-manual-20260102T000000Z", holdCount: 1, label: "before the move" }),
    ]);
  });
});

describe("parseDestroyPlan", () => {
  it("lists the candidates and the space freed", () => {
    expect(parseDestroyPlan(readFixture("zfs/destroy-nvp.txt"))).toEqual({
      candidates: ["tank/data@notlost-auto-20260101T000000Z"],
      reclaimBytes: 12288,
    });
  });
});

describe("parseDestroyReclaim", () => {
  it("reads the one reclaim line of a combined dry run", () => {
    expect(parseDestroyReclaim(readFixture("zfs/destroy-nvp-combined.txt"))).toBe(53248);
  });

  it("refuses output without a reclaim line", () => {
    expect(() => parseDestroyReclaim("destroy\ttank@a\n")).toThrow(/No reclaim line/);
  });
});

describe("parseHolds", () => {
  it("shows a hold someone else made", () => {
    expect(parseHolds(readFixture("zfs/holds.txt")).map(({ snapshot, tag }) => [snapshot, tag])).toEqual([
      ["tank/data@notlost-manual-20260102T000000Z", "notlost"],
      ["tank/data@notlost-manual-20260102T000000Z", "someone-else"],
    ]);
  });
});

describe("parseZfsVersion", () => {
  it("reads the userland version", () => {
    expect(parseZfsVersion(readFixture("zfs/version.txt"))).toEqual({ major: 2, minor: 1, patch: 11, raw: "2.1.11-1" });
    expect(parseZfsVersion(readFixture("zfs/version-ubuntu.txt"))).toMatchObject({ major: 2, minor: 1, patch: 5 });
  });

  it("reads the version of a Proxmox VE host (the NAS acceptance)", () => {
    expect(parseZfsVersion(readFixture("zfs/version-pve.txt"))).toEqual({ major: 2, minor: 4, patch: 4, raw: "2.4.4-pve1" });
  });

  it("knows OpenZFS turned compression on by default in 2.2", () => {
    expect([version(2, 1), version(2, 2), version(2, 4), version(3, 0)].map(defaultCompression)).toEqual(["off", "on", "on", "on"]);
  });

  it("knows what is supported", () => {
    expect([version(2, 0), version(2, 1), version(2, 3), version(3, 0)].map(isSupportedZfsVersion)).toEqual([false, true, true, true]);
  });

  it("fails on output without a version", () => {
    expect(() => parseZfsVersion("command not found")).toThrow(/zfs version/);
  });
});

describe("classifyZfsFailure", () => {
  it.each([
    ["zfs/stderr-busy.txt", "busy"],
    ["zfs/stderr-destroy-busy.txt", "busy"],
    ["zfs/stderr-scrub-resilvering.txt", "busy"],
    ["zfs/stderr-scrub-stop-resilvering.txt", "busy"],
    ["zfs/stderr-dependent-clones.txt", "dependent-clones"],
    ["zfs/stderr-exists.txt", "exists"],
    ["zfs/stderr-hold-exists.txt", "held"],
    ["zfs/stderr-no-such-hold.txt", "no-such-hold"],
    ["zfs/stderr-in-use-elsewhere.txt", "in-use-elsewhere"],
    ["zfs/stderr-not-found.txt", "not-found"],
  ])("%s is %s", (fixture, reason) => {
    expect(classifyZfsFailure(readFixture(fixture))).toBe(reason);
  });

  it("falls back to unknown and keeps ZFS's own message", () => {
    expect(classifyZfsFailure("something odd")).toBe("unknown");
    expect(zfsFailureMessage(readFixture("zfs/stderr-dependent-clones.txt"))).toContain("tank/clone");
  });
});

function space(usedBytes: number, availableBytes = 10737418240) {
  return { usedBytes, availableBytes };
}

/** A listing row of these first eight columns, with compression, quota and readonly. */
function datasetRow(cells: string) {
  return `${cells}\tlz4\t0\toff\t-\t-\n`;
}

function properties(compression: string, quotaBytes: number | null = null, readOnly = false) {
  return { compression, quotaBytes, readOnly, sizeBytes: null, sparse: null };
}

function version(major: number, minor: number) {
  return { major, minor, patch: 0, raw: "" };
}
