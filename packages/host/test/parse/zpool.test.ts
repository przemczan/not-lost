import { describe, expect, it } from "vitest";
import { parseImportablePools, parseImportedPools, parseLeafVdevs, parsePoolStatusVdevs } from "../../src/real/parse/zpool.ts";
import { readFixture } from "../support/fixture.ts";

describe("parseImportablePools", () => {
  it("finds no pools when there is nothing to import", () => {
    expect(parseImportablePools(readFixture("zpool/import-none.txt"))).toEqual([]);
  });

  it("reads name, GUID and state of every pool, including a name with a space", () => {
    expect(parseImportablePools(readFixture("zpool/import-online.txt"))).toEqual([
      { name: "tank", guid: "12345678901234567890", state: "ONLINE", heldElsewhere: false, vdevs: ["sda"] },
      { name: "backup disk", guid: "42", state: "DEGRADED", heldElsewhere: false, vdevs: ["sdb"] },
    ]);
  });

  it("flags a pool that another system holds", () => {
    expect(parseImportablePools(readFixture("zpool/import-held-elsewhere.txt"))).toEqual([
      { name: "tank", guid: "12345678901234567890", state: "ONLINE", heldElsewhere: true, vdevs: ["sda"] },
    ]);
  });

  it("reads the leaf vdevs of mirrors, logs and spares, and of a pool held elsewhere", () => {
    expect(parseImportablePools(readFixture("zpool/import-vdevs.txt"))).toEqual([
      {
        name: "vault",
        guid: "9876543210987654321",
        state: "ONLINE",
        heldElsewhere: false,
        vdevs: ["ata-WDC_WD40EFRX-68N32N0_WD-A1-part1", "sdc1", "nvme0n1p2", "/dev/sdd1"],
      },
      { name: "roaming", guid: "555", state: "ONLINE", heldElsewhere: true, vdevs: ["sde1"] },
    ]);
  });
});

describe("parseImportedPools", () => {
  it("reads zpool list -Hp, keeping the GUID as text", () => {
    expect(parseImportedPools(readFixture("zpool/list-hp.txt"))).toEqual([
      {
        name: "tank",
        guid: "12345678901234567890",
        sizeBytes: 4000787030016,
        allocatedBytes: 1500000000000,
        freeBytes: 2500787030016,
        health: "ONLINE",
      },
      { name: "scratch", guid: "77", sizeBytes: 1000000, allocatedBytes: 0, freeBytes: 1000000, health: "DEGRADED" },
    ]);
  });

  it("rejects a line with the wrong number of columns", () => {
    expect(() => parseImportedPools("tank\t1\n")).toThrow(/columns/);
  });
});

describe("parsePoolStatusVdevs", () => {
  it("reads the full paths of zpool status -P -L, pool by pool", () => {
    expect(parsePoolStatusVdevs(readFixture("zpool/status-pl.txt"))).toEqual(
      new Map([
        ["vault", ["/dev/sdb1", "/dev/sdc1", "/dev/nvme0n1p2", "/dev/sdd1"]],
        ["tank", ["/dev/sde1"]],
      ]),
    );
  });

  it("finds no pools when there are none", () => {
    expect(parsePoolStatusVdevs("no pools available\n")).toEqual(new Map());
  });
});

describe("parseLeafVdevs", () => {
  it("finds nothing without a config tree", () => {
    expect(parseLeafVdevs("")).toEqual([]);
  });
});
