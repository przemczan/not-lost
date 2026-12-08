import { describe, expect, it } from "vitest";
import {
  datasetPath,
  formatRetention,
  formatRetentionCounts,
  inheritedRetention,
  isSelectable,
  listOfNames,
  refusalText,
  retentionSourceText,
  snapshotCount,
} from "./snapshot-labels.ts";
import { makeSnapshot, retentionSettings } from "./test-helpers.ts";

describe("formatRetention", () => {
  it.each([
    [{ days: 7, weeks: 4, months: 6, years: 0 }, "7 days, 4 weeks, 6 months"],
    [{ days: 1, weeks: 1, months: 1, years: 1 }, "1 day, 1 week, 1 month, 1 year"],
    [{ days: 7, weeks: 0, months: 12, years: 3 }, "7 days, 12 months, 3 years"],
    [{ days: 0, weeks: 0, months: 0, years: 2 }, "2 years"],
  ])("says %j as %s", (policy, text) => {
    expect(formatRetention(policy)).toBe(text);
  });

  it("says every count, zeros too, where each is shown", () => {
    expect(formatRetentionCounts({ days: 7, weeks: 4, months: 6, years: 0 })).toBe("7 days, 4 weeks, 6 months, 0 years");
  });
});

describe("snapshot labels", () => {
  it("counts snapshots with the right plural", () => {
    expect(snapshotCount(1)).toBe("1 snapshot");
    expect(snapshotCount(2)).toBe("2 snapshots");
  });

  it("selects only the snapshots that can be removed, Other ones too", () => {
    expect(isSelectable(makeSnapshot())).toBe(true);
    expect(isSelectable(makeSnapshot({ kind: "other", name: "autosnap_2026-12-01_00:00:01_monthly" }))).toBe(true);
    expect(isSelectable(makeSnapshot({ actions: ["unprotect"] }))).toBe(false);
    expect(isSelectable(makeSnapshot({ actions: [] }))).toBe(false);
  });

  it("says why a snapshot is refused, with ZFS's own message", () => {
    expect(refusalText("protected", "held")).toBe("It is protected. Unprotect it first.");
    expect(refusalText("zfs-refused", "snapshot has dependent clones")).toBe("ZFS refused: snapshot has dependent clones");
  });

  it("names a dataset by its path below the pool, the root by the pool", () => {
    expect(datasetPath("tank")).toBe("tank");
    expect(datasetPath("tank/backups/photos")).toBe("backups/photos");
    expect(listOfNames(["a", "b", "c"])).toBe("a, b and c");
  });

  it("says where a dataset's retention comes from", () => {
    const policy = { days: 7, weeks: 4, months: 6, years: 0 };
    expect(retentionSourceText({ source: "own", from: null, policy })).toBe("Own retention");
    expect(retentionSourceText({ source: "parent", from: "tank/backups", policy })).toBe("Retention from backups");
    expect(retentionSourceText({ source: "pool", from: null, policy })).toBe("Disk retention");
  });

  it("finds the policy a dataset inherits: its nearest parent's own, else the disk's", () => {
    const own = { days: 1, weeks: 0, months: 12, years: 3 };
    const settings = retentionSettings({}, [{ path: "backups", policy: own }]);
    expect(inheritedRetention({ path: "backups/photos/2026" }, settings)).toEqual({ from: "backups", policy: own });
    expect(inheritedRetention({ path: "backups" }, settings)).toEqual({ from: null, policy: settings.disk });
  });
});
