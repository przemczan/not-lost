import { describe, expect, it } from "vitest";
import { parseImportablePools, parseImportedPools } from "../../src/real/parse/zpool.ts";
import { readFixture } from "../support/fixture.ts";

describe("parseImportablePools", () => {
  it("finds no pools when there is nothing to import", () => {
    expect(parseImportablePools(readFixture("zpool/import-none.txt"))).toEqual([]);
  });

  it("reads name, GUID and state of every pool, including a name with a space", () => {
    expect(parseImportablePools(readFixture("zpool/import-online.txt"))).toEqual([
      { name: "tank", guid: "12345678901234567890", state: "ONLINE", heldElsewhere: false },
      { name: "backup disk", guid: "42", state: "DEGRADED", heldElsewhere: false },
    ]);
  });

  it("flags a pool that another system holds", () => {
    expect(parseImportablePools(readFixture("zpool/import-held-elsewhere.txt"))).toEqual([
      { name: "tank", guid: "12345678901234567890", state: "ONLINE", heldElsewhere: true },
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
