import { describe, expect, it } from "vitest";
import { isSupportedZfsVersion } from "../../src/ports/zfs.ts";
import {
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
  it("reads type, mounted, mountpoint, canmount and encryption, and a zvol's dashes", () => {
    expect(parseDatasets(readFixture("zfs/list-datasets.txt"))).toEqual([
      { name: "tank", type: "filesystem", mounted: true, mountpoint: "/tank", canMount: "on", encrypted: false },
      { name: "tank/archive", type: "filesystem", mounted: false, mountpoint: "/tank/archive", canMount: "noauto", encrypted: false },
      { name: "tank/vault", type: "filesystem", mounted: true, mountpoint: "/tank/vault", canMount: "on", encrypted: true },
      { name: "tank/legacy", type: "filesystem", mounted: false, mountpoint: null, canMount: "on", encrypted: false },
      { name: "tank/container", type: "filesystem", mounted: false, mountpoint: null, canMount: "off", encrypted: false },
      { name: "tank/vm", type: "zvol", mounted: false, mountpoint: null, canMount: null, encrypted: false },
    ]);
  });

  it("refuses an unknown type, and a filesystem without canmount", () => {
    expect(() => parseDatasets("tank/s\tsnapshot\t-\t-\t-\toff\n")).toThrow(/Unknown dataset type/);
    expect(() => parseDatasets("tank\tfilesystem\tyes\t/tank\t-\toff\n")).toThrow(/Unknown canmount/);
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

function version(major: number, minor: number) {
  return { major, minor, patch: 0, raw: "" };
}
