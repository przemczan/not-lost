import { describe, expect, it } from "vitest";
import { formatRetention, isSelectable, snapshotCount } from "./snapshot-labels.ts";
import { makeSnapshot } from "./test-helpers.ts";

describe("formatRetention", () => {
  it.each([
    [{ days: 7, weeks: 4, months: 6 }, "7 days, 4 weeks, 6 months"],
    [{ days: 1, weeks: 1, months: 1 }, "1 day, 1 week, 1 month"],
    [{ days: 7, weeks: 0, months: 12 }, "7 days, 12 months"],
    [{ days: 0, weeks: 0, months: 1 }, "1 month"],
  ])("says %j as %s", (policy, text) => {
    expect(formatRetention(policy)).toBe(text);
  });
});

describe("snapshot labels", () => {
  it("counts snapshots with the right plural", () => {
    expect(snapshotCount(1)).toBe("1 snapshot");
    expect(snapshotCount(2)).toBe("2 snapshots");
  });

  it("selects only the snapshots that can be removed", () => {
    expect(isSelectable(makeSnapshot())).toBe(true);
    expect(isSelectable(makeSnapshot({ actions: ["unprotect"] }))).toBe(false);
    expect(isSelectable(makeSnapshot({ actions: [] }))).toBe(false);
  });
});
