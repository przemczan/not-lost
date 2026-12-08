import { describe, expect, it } from "vitest";
import { isSupportedZfsVersion } from "../../src/ports/zfs.ts";
import {
  destroyCandidateTypesArgv,
  parseDatasetDestroyPlan,
  parseDatasets,
  parseDestroyPlan,
  parseDestroyReclaim,
  parseHolds,
  parseSnapshots,
  parseZfsVersion,
} from "../../src/real/parse/zfs.ts";
import { classifyZfsFailure, zfsFailureMessage } from "../../src/real/parse/zfsErrors.ts";
import { readFixture } from "../support/fixture.ts";

describe("parseDatasets", () => {
  it("reads type, mounted, mountpoint, canmount, encryption and exact used and available bytes, and a zvol's dashes", () => {
    expect(parseDatasets(readFixture("zfs/list-datasets.txt"))).toEqual([
      { name: "tank", type: "filesystem", mounted: true, mountpoint: "/tank", canMount: "on", encrypted: false, ...space(13958914048) },
      {
        name: "tank/archive",
        type: "filesystem",
        mounted: false,
        mountpoint: "/tank/archive",
        canMount: "noauto",
        encrypted: false,
        ...space(98304),
      },
      {
        name: "tank/vault",
        type: "filesystem",
        mounted: true,
        mountpoint: "/tank/vault",
        canMount: "on",
        encrypted: true,
        ...space(5368709120),
      },
      { name: "tank/legacy", type: "filesystem", mounted: false, mountpoint: null, canMount: "on", encrypted: false, ...space(24576) },
      {
        name: "tank/container",
        type: "filesystem",
        mounted: false,
        mountpoint: null,
        canMount: "off",
        encrypted: false,
        ...space(49152, 1073741824),
      },
      {
        name: "tank/vm",
        type: "zvol",
        mounted: false,
        mountpoint: null,
        canMount: null,
        encrypted: false,
        ...space(8589934592, 19327352832),
      },
    ]);
  });

  it("refuses an unknown type, a filesystem without canmount, and a row without the space columns", () => {
    expect(() => parseDatasets("tank/s\tsnapshot\t-\t-\t-\toff\t0\t0\n")).toThrow(/Unknown dataset type/);
    expect(() => parseDatasets("tank\tfilesystem\tyes\t/tank\t-\toff\t0\t0\n")).toThrow(/Unknown canmount/);
    expect(() => parseDatasets("tank\tfilesystem\tyes\t/tank\ton\toff\n")).toThrow(/Expected 8/);
    expect(() => parseDatasets("tank\tfilesystem\tyes\t/tank\ton\toff\t1.5G\t0\n")).toThrow(/Not a number/);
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

function version(major: number, minor: number) {
  return { major, minor, patch: 0, raw: "" };
}
