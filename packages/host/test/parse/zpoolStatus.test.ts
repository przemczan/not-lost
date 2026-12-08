import { describe, expect, it } from "vitest";
import { parseNiceNumber, parsePoolStatus, parseScan, parseZfsDate, type ParsedStatusLeaf } from "../../src/real/parse/zpoolStatus.ts";
import { readFixture } from "../support/fixture.ts";

/** ZFS prints local time, so the expected instants are local too. */
const local = (...parts: [number, number, number, number, number, number]) => new Date(...parts).toISOString();

const leaf = (name: string, extra: Partial<ParsedStatusLeaf> = {}): ParsedStatusLeaf => ({
  name,
  state: "online",
  readErrors: 0,
  writeErrors: 0,
  checksumErrors: 0,
  missing: false,
  replacing: null,
  ...extra,
});

describe("parsePoolStatus", () => {
  it("reads a pool that was never scrubbed", () => {
    expect(parsePoolStatus(readFixture("zpool-status/online-never-scrubbed.txt"))).toEqual({
      state: "online",
      leaves: [leaf("/dev/sdb1")],
      scan: null,
      dataErrors: 0,
      message: null,
    });
  });

  it("reads a running scrub's start and progress", () => {
    const status = parsePoolStatus(readFixture("zpool-status/scrub-running.txt"));
    expect(status.leaves).toEqual([leaf("/dev/sdb1"), leaf("/dev/sdc1")]);
    expect(status.scan).toEqual({
      kind: "scrub",
      state: "running",
      progress: expect.closeTo(0.2232, 6),
      startedAt: local(2026, 11, 6, 10, 0, 1),
      finishedAt: null,
      bytesRepaired: 0,
      errors: 0,
    });
  });

  it("reads a finished scrub's repairs, its start from its duration, and the host's message", () => {
    const status = parsePoolStatus(readFixture("zpool-status/scrub-repaired.txt"));
    expect(status.leaves[1]).toEqual(leaf("/dev/sdc1", { checksumErrors: 14 }));
    const finishedAt = local(2026, 11, 7, 12, 3, 5);
    expect(status.scan).toEqual({
      kind: "scrub",
      state: "finished",
      progress: 1,
      startedAt: new Date(Date.parse(finishedAt) - (26 * 3600 + 3 * 60 + 4) * 1000).toISOString(),
      finishedAt,
      bytesRepaired: 1.5 * 1024 * 1024,
      errors: 0,
    });
    expect(status.message).toBe(
      "One or more devices has experienced an unrecoverable error. An attempt was made to correct the error. Applications are unaffected. " +
        "Determine if the device needs to be replaced, and clear the errors using 'zpool clear' or replace the device with 'zpool replace'.",
    );
  });

  it("reads a canceled scrub, which keeps only when it ended", () => {
    const at = local(2026, 11, 8, 9, 15, 30);
    expect(parsePoolStatus(readFixture("zpool-status/scrub-canceled.txt")).scan).toEqual({
      kind: "scrub",
      state: "canceled",
      progress: 0,
      startedAt: at,
      finishedAt: at,
      bytesRepaired: 0,
      errors: 0,
    });
  });

  it("reads a running resilver", () => {
    const status = parsePoolStatus(readFixture("zpool-status/resilver-running.txt"));
    expect(status.leaves).toEqual([leaf("/dev/sdb1"), leaf("/dev/sdc1")]);
    expect(status.scan).toEqual({
      kind: "resilver",
      state: "running",
      progress: expect.closeTo(0.1085, 6),
      startedAt: local(2026, 11, 8, 8, 0, 0),
      finishedAt: null,
      bytesRepaired: 200 * 1024 ** 3,
      errors: 0,
    });
    expect(status.message).toContain("currently being resilvered");
  });

  it("reads a degraded mirror whose missing side is shown by its GUID", () => {
    const status = parsePoolStatus(readFixture("zpool-status/degraded-missing.txt"));
    expect(status.state).toBe("degraded");
    expect(status.leaves).toEqual([leaf("/dev/sdb1"), leaf("222333444555666777", { state: "unavailable", missing: true })]);
    expect(status.message).toMatch(/^One or more devices could not be used .* Replace the device using 'zpool replace'\.$/);
  });

  it("reads a failing side being replaced: its old leaf first with its errors, then the new one, both in replacing-1", () => {
    const status = parsePoolStatus(readFixture("zpool-status/replacing-failing.txt"));
    expect(status.state).toBe("online");
    expect(status.leaves).toEqual([
      leaf("/dev/sdb1"),
      leaf("/dev/sdc1", { readErrors: 3, checksumErrors: 12, replacing: "old" }),
      leaf("/dev/sdd1", { replacing: "new" }),
    ]);
    expect(status.scan).toMatchObject({ kind: "resilver", state: "running" });
  });

  it("reads a missing side being replaced: the old leaf by its GUID, unavailable, then the new one", () => {
    const status = parsePoolStatus(readFixture("zpool-status/replacing-missing.txt"));
    expect(status.state).toBe("degraded");
    expect(status.leaves).toEqual([
      leaf("/dev/sdb1"),
      leaf("222333444555666777", { state: "unavailable", missing: true, replacing: "old" }),
      leaf("/dev/sdd1", { replacing: "new" }),
    ]);
    expect(status.scan).toMatchObject({ kind: "resilver", state: "running" });
  });

  it("reads the -g twin of a replace as the same leaves, which can't tell the replacing vdev by its GUID", () => {
    const byGuid = parsePoolStatus(readFixture("zpool-status/replacing-missing.g.txt"));
    expect(byGuid.leaves.map(({ name, replacing }) => ({ name, replacing }))).toEqual([
      { name: "111222333444555666", replacing: null },
      { name: "222333444555666777", replacing: null },
      { name: "333444555666777888", replacing: null },
    ]);
  });

  it("reads a Single pool's leaf being replaced, directly under the pool, without failing", () => {
    const status = parsePoolStatus(
      [
        "  pool: tank",
        " state: ONLINE",
        "config:",
        "",
        "\tNAME             STATE     READ WRITE CKSUM",
        "\ttank             ONLINE       0     0     0",
        "\t  replacing-0    ONLINE       0     0     0",
        "\t    /dev/sdb1    ONLINE       0     0     0",
        "\t    /dev/sdc1    ONLINE       0     0     0  (resilvering)",
        "",
        "errors: No known data errors",
        "",
      ].join("\n"),
    );
    expect(status.leaves).toEqual([leaf("/dev/sdb1", { replacing: "old" }), leaf("/dev/sdc1", { replacing: "new" })]);
  });

  it("reads the count of damaged files and a finished scrub's errors", () => {
    const status = parsePoolStatus(readFixture("zpool-status/data-errors.txt"));
    expect(status.dataErrors).toBe(3);
    expect(status.scan).toMatchObject({ state: "finished", errors: 3 });
    expect(status.leaves).toEqual([leaf("/dev/sdb1", { checksumErrors: 6 })]);
  });

  it("reads the damaged files of a pool recorded on the NAS, its last scrub clean and long finished", () => {
    const status = parsePoolStatus(readFixture("zpool-status/nas-data-errors.txt"));
    expect(status).toMatchObject({ state: "online", dataErrors: 4, leaves: [leaf("/dev/sdb1")] });
    expect(status.scan).toMatchObject({
      kind: "scrub",
      state: "finished",
      errors: 0,
      bytesRepaired: 0,
      finishedAt: local(2025, 8, 14, 8, 22, 40),
    });
  });

  it("reads a never-scrubbed pool on a partition, recorded on the NAS", () => {
    expect(parsePoolStatus(readFixture("zpool-status/nas-partition-never-scrubbed.txt"))).toEqual({
      state: "online",
      leaves: [leaf("/dev/sdb2")],
      scan: null,
      dataErrors: 0,
      message: null,
    });
  });

  it.each([
    "online-never-scrubbed",
    "scrub-running",
    "scrub-repaired",
    "scrub-canceled",
    "resilver-running",
    "degraded-missing",
    "data-errors",
    "replacing-failing",
    "replacing-missing",
    "nas-data-errors",
    "nas-partition-never-scrubbed",
  ])("reads the -g twin of %s as the same tree with vdev GUIDs for names", (name) => {
    const byPath = parsePoolStatus(readFixture(`zpool-status/${name}.txt`));
    const byGuid = parsePoolStatus(readFixture(`zpool-status/${name}.g.txt`));
    expect(byGuid.leaves).toHaveLength(byPath.leaves.length);
    expect(byGuid.leaves.every((guidLeaf) => /^\d+$/.test(guidLeaf.name))).toBe(true);
    expect(byGuid.leaves.map((guidLeaf) => guidLeaf.state)).toEqual(byPath.leaves.map((pathLeaf) => pathLeaf.state));
    expect(byGuid.leaves.map((guidLeaf) => guidLeaf.readErrors)).toEqual(byPath.leaves.map((pathLeaf) => pathLeaf.readErrors));
    expect({ ...byGuid, leaves: [] }).toEqual({ ...byPath, leaves: [] });
  });

  it("finds no scan when the scan line is absent, and keeps a spare's and a note's leaf", () => {
    const status = parsePoolStatus(
      [
        "  pool: tank",
        " state: ONLINE",
        "config:",
        "",
        "\tNAME          STATE     READ WRITE CKSUM",
        "\ttank          ONLINE       0     0     0",
        "\t  /dev/sde1   ONLINE       2     1     0  (repairing)",
        "\tspares",
        "\t  /dev/sdf1   AVAIL",
        "",
        "errors: No known data errors",
        "",
      ].join("\n"),
    );
    expect(status.scan).toBeNull();
    expect(status.leaves).toEqual([leaf("/dev/sde1", { readErrors: 2, writeErrors: 1 }), leaf("/dev/sdf1")]);
  });

  it("refuses output without a pool", () => {
    expect(() => parsePoolStatus("no pools available\n")).toThrow(/Cannot parse/);
  });
});

describe("parseScan", () => {
  it("reads a finished resilver and a sequential one that names its vdev", () => {
    expect(parseScan("resilvered 1.23G in 00:10:12 with 0 errors on Sun Dec  6 10:00:02 2026")).toMatchObject({
      kind: "resilver",
      state: "finished",
      bytesRepaired: Math.round(1.23 * 1024 ** 3),
    });
    expect(parseScan("resilvered (mirror-0) 12K in 00:00:01 with 0 errors on Sun Dec  6 10:00:02 2026")).toMatchObject({
      kind: "resilver",
      bytesRepaired: 12 * 1024,
    });
  });

  it("counts a paused scrub as running, from when it started", () => {
    expect(
      parseScan(
        "scrub paused since Sun Dec  6 11:00:00 2026\nscrub started on Sun Dec  6 10:00:00 2026\n1T / 2T scanned, 1T / 2T issued\n0B repaired, 50.00% done",
      ),
    ).toMatchObject({ kind: "scrub", state: "running", progress: 0.5, startedAt: local(2026, 11, 6, 10, 0, 0) });
  });

  it("takes the progress from issued over total bytes when no percentage is given", () => {
    expect(parseScan("scrub in progress since Sun Dec  6 10:00:01 2026\n1T / 4T scanned at 1G/s, 1T / 4T issued at 1G/s")?.progress).toBe(
      0.25,
    );
  });

  it("finds none for none requested and for a line it doesn't know", () => {
    expect(parseScan("none requested")).toBeNull();
    expect(parseScan("something new")).toBeNull();
  });
});

describe("parseZfsDate and parseNiceNumber", () => {
  it("reads ctime's local time, with a one-digit day padded by a space", () => {
    expect(parseZfsDate("Sun Dec  6 10:00:01 2026")).toBe(local(2026, 11, 6, 10, 0, 1));
    expect(parseZfsDate("Mon Oct 12 03:36:45 2025")).toBe(local(2025, 9, 12, 3, 36, 45));
    expect(() => parseZfsDate("yesterday")).toThrow(/Cannot parse ZFS date/);
  });

  it("reads exact and suffixed numbers", () => {
    expect(parseNiceNumber("0B")).toBe(0);
    expect(parseNiceNumber("12345")).toBe(12345);
    expect(parseNiceNumber("1.50M")).toBe(1572864);
    expect(parseNiceNumber("2T")).toBe(2 * 1024 ** 4);
    expect(() => parseNiceNumber("x")).toThrow(/Not a ZFS number/);
  });
});
