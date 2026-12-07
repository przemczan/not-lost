import type { RetentionPolicy, SnapshotKind } from "@notlost/contracts";
import { describe, expect, it } from "vitest";
import { isoWeekStart, selectPrune, utcYearStart, type PruneCandidate } from "./prune-rule.ts";

/** A snapshot named by its creation time, so expectations read as dates. */
const snap = (iso: string, kind: SnapshotKind = "automatic", held = false, name = iso): PruneCandidate => ({
  name,
  kind,
  createdAt: new Date(iso),
  held,
});

const policy = (days: number, weeks: number, months: number, years = 0): RetentionPolicy => ({ days, weeks, months, years });
const none: ReadonlySet<string> = new Set();

function run(isos: string[], p: RetentionPolicy, now: string) {
  return selectPrune(
    isos.map((i) => snap(i)),
    p,
    new Date(now),
    none,
  );
}

describe("day boundaries", () => {
  it.each([
    {
      title: "23:59:59Z and 00:00:00Z of the next day are different days",
      now: "2026-03-10T12:00:00Z",
      policy: policy(2, 0, 0),
      snaps: ["2026-03-09T23:59:59Z", "2026-03-10T00:00:00Z", "2026-03-09T00:00:00Z", "2026-03-08T23:59:59Z"],
      keep: ["2026-03-10T00:00:00Z", "2026-03-09T23:59:59Z"],
      destroy: ["2026-03-08T23:59:59Z", "2026-03-09T00:00:00Z"],
    },
    {
      title: "several runs a day keep the newest",
      now: "2026-03-10T20:00:00Z",
      policy: policy(1, 0, 0),
      snaps: ["2026-03-10T01:00:00Z", "2026-03-10T09:00:00Z", "2026-03-10T17:00:00Z"],
      keep: ["2026-03-10T17:00:00Z"],
      destroy: ["2026-03-10T01:00:00Z", "2026-03-10T09:00:00Z"],
    },
    {
      title: "a day past the count goes, the last counted day stays",
      now: "2026-03-10T00:00:00Z",
      policy: policy(3, 0, 0),
      snaps: ["2026-03-08T00:00:00Z", "2026-03-07T23:59:59Z"],
      keep: ["2026-03-08T00:00:00Z"],
      destroy: ["2026-03-07T23:59:59Z"],
    },
  ])("$title", ({ now, policy: p, snaps, keep, destroy }) => {
    expect(run(snaps, p, now)).toEqual({ keep, destroy, skippedViewed: [] });
  });
});

describe("ISO week boundaries", () => {
  it.each([
    {
      title: "Sun 2026-01-04 and Mon 2026-01-05 are different weeks",
      now: "2026-01-07T12:00:00Z",
      policy: policy(0, 1, 0),
      snaps: ["2026-01-04T23:59:59Z", "2026-01-05T00:00:00Z"],
      keep: ["2026-01-05T00:00:00Z"],
      destroy: ["2026-01-04T23:59:59Z"],
    },
    {
      title: "two weeks reach back over Sunday, one snapshot per week",
      now: "2026-01-07T12:00:00Z",
      policy: policy(0, 2, 0),
      snaps: ["2026-01-04T23:59:59Z", "2025-12-29T00:00:00Z", "2026-01-06T00:00:00Z", "2025-12-28T23:59:59Z"],
      keep: ["2026-01-06T00:00:00Z", "2026-01-04T23:59:59Z"],
      destroy: ["2025-12-28T23:59:59Z", "2025-12-29T00:00:00Z"],
    },
    {
      title: "Thu 2026-12-31 and Fri 2027-01-01 share an ISO week: the newest wins; Sun 12-27 is the week before",
      now: "2027-01-01T10:00:00Z",
      policy: policy(0, 1, 0),
      snaps: ["2026-12-31T23:00:00Z", "2027-01-01T01:00:00Z", "2026-12-28T00:00:00Z", "2026-12-27T23:59:59Z"],
      keep: ["2027-01-01T01:00:00Z"],
      destroy: ["2026-12-27T23:59:59Z", "2026-12-28T00:00:00Z", "2026-12-31T23:00:00Z"],
    },
    {
      title: "a week count crossing the year end",
      now: "2027-01-04T10:00:00Z",
      policy: policy(0, 3, 0),
      snaps: ["2027-01-04T00:00:00Z", "2026-12-30T00:00:00Z", "2026-12-23T00:00:00Z", "2026-12-20T00:00:00Z"],
      keep: ["2027-01-04T00:00:00Z", "2026-12-30T00:00:00Z", "2026-12-23T00:00:00Z"],
      destroy: ["2026-12-20T00:00:00Z"],
    },
  ])("$title", ({ now, policy: p, snaps, keep, destroy }) => {
    expect(run(snaps, p, now)).toEqual({ keep, destroy, skippedViewed: [] });
  });

  it("isoWeekStart is the Monday 00:00Z", () => {
    expect(isoWeekStart(Date.parse("2026-01-04T23:59:59Z"))).toBe(Date.parse("2025-12-29T00:00:00Z"));
    expect(isoWeekStart(Date.parse("2026-01-05T00:00:00Z"))).toBe(Date.parse("2026-01-05T00:00:00Z"));
    expect(isoWeekStart(Date.parse("1969-12-31T12:00:00Z"))).toBe(Date.parse("1969-12-29T00:00:00Z"));
  });
});

describe("month boundaries", () => {
  it.each([
    {
      title: "Jan 31 and Feb 1 are different months",
      now: "2026-02-15T00:00:00Z",
      policy: policy(0, 0, 1),
      snaps: ["2026-01-31T23:59:59Z", "2026-02-01T00:00:00Z"],
      keep: ["2026-02-01T00:00:00Z"],
      destroy: ["2026-01-31T23:59:59Z"],
    },
    {
      title: "February of the leap year 2028 ends on the 29th",
      now: "2028-03-15T00:00:00Z",
      policy: policy(0, 0, 2),
      snaps: ["2028-01-31T23:59:59Z", "2028-02-01T00:00:00Z", "2028-02-29T23:59:59Z", "2028-03-01T00:00:00Z", "2028-03-14T00:00:00Z"],
      keep: ["2028-03-14T00:00:00Z", "2028-02-29T23:59:59Z"],
      destroy: ["2028-01-31T23:59:59Z", "2028-02-01T00:00:00Z", "2028-03-01T00:00:00Z"],
    },
    {
      title: "months count back over the year end",
      now: "2027-01-10T00:00:00Z",
      policy: policy(0, 0, 3),
      snaps: ["2027-01-02T00:00:00Z", "2026-11-30T00:00:00Z", "2026-10-31T23:59:59Z"],
      keep: ["2027-01-02T00:00:00Z", "2026-11-30T00:00:00Z"],
      destroy: ["2026-10-31T23:59:59Z"],
    },
  ])("$title", ({ now, policy: p, snaps, keep, destroy }) => {
    expect(run(snaps, p, now)).toEqual({ keep, destroy, skippedViewed: [] });
  });
});

describe("year boundaries", () => {
  it.each([
    {
      title: "Dec 31 23:59:59Z and Jan 1 00:00:00Z are different years; year 1 is the current one",
      now: "2027-03-10T12:00:00Z",
      policy: policy(0, 0, 0, 2),
      snaps: ["2026-12-31T23:59:59Z", "2027-01-01T00:00:00Z", "2026-06-01T00:00:00Z", "2025-12-31T23:59:59Z"],
      keep: ["2027-01-01T00:00:00Z", "2026-12-31T23:59:59Z"],
      destroy: ["2025-12-31T23:59:59Z", "2026-06-01T00:00:00Z"],
    },
    {
      title: "a year with no snapshot still counts, and older years go",
      now: "2027-03-10T12:00:00Z",
      policy: policy(0, 0, 0, 3),
      snaps: ["2027-02-01T00:00:00Z", "2025-05-01T00:00:00Z", "2024-12-31T00:00:00Z"],
      keep: ["2027-02-01T00:00:00Z", "2025-05-01T00:00:00Z"],
      destroy: ["2024-12-31T00:00:00Z"],
    },
    {
      title: "years add to the other counts",
      now: "2027-03-10T12:00:00Z",
      policy: policy(1, 0, 0, 2),
      snaps: ["2027-03-10T08:00:00Z", "2027-03-09T08:00:00Z", "2026-11-01T00:00:00Z", "2026-03-01T00:00:00Z"],
      keep: ["2027-03-10T08:00:00Z", "2026-11-01T00:00:00Z"],
      destroy: ["2026-03-01T00:00:00Z", "2027-03-09T08:00:00Z"],
    },
  ])("$title", ({ now, policy: p, snaps, keep, destroy }) => {
    expect(run(snaps, p, now)).toEqual({ keep, destroy, skippedViewed: [] });
  });

  it("utcYearStart is Jan 1 00:00Z", () => {
    expect(utcYearStart(Date.parse("2026-12-31T23:59:59Z"))).toBe(Date.parse("2026-01-01T00:00:00Z"));
    expect(utcYearStart(Date.parse("2027-01-01T00:00:00Z"))).toBe(Date.parse("2027-01-01T00:00:00Z"));
  });
});

describe("union of the rules", () => {
  it("D=1, W=0, M=2 keeps today's and last month's newest only", () => {
    const result = run(
      ["2026-03-10T08:00:00Z", "2026-03-09T08:00:00Z", "2026-02-20T08:00:00Z", "2026-02-05T08:00:00Z", "2026-01-31T08:00:00Z"],
      policy(1, 0, 2),
      "2026-03-10T12:00:00Z",
    );
    expect(result).toEqual({
      keep: ["2026-03-10T08:00:00Z", "2026-02-20T08:00:00Z"],
      destroy: ["2026-01-31T08:00:00Z", "2026-02-05T08:00:00Z", "2026-03-09T08:00:00Z"],
      skippedViewed: [],
    });
  });

  it("a snapshot kept by only one rule is kept", () => {
    // Wed 2026-03-11: the Mon 03-09 snapshot is outside D=1 and M=0 but inside W=1.
    const result = run(["2026-03-09T08:00:00Z", "2026-03-11T08:00:00Z"], policy(1, 1, 0), "2026-03-11T12:00:00Z");
    expect(result.keep).toEqual(["2026-03-11T08:00:00Z"]);
    expect(result.destroy).toEqual(["2026-03-09T08:00:00Z"]);
    const weeks = run(["2026-03-09T08:00:00Z"], policy(1, 1, 0), "2026-03-11T12:00:00Z");
    expect(weeks.keep).toEqual(["2026-03-09T08:00:00Z"]);
  });
});

describe("counts of 0", () => {
  it.each([
    [policy(0, 0, 0), []],
    [policy(1, 0, 0), ["2026-03-10T08:00:00Z"]],
    [policy(0, 1, 0), ["2026-03-10T08:00:00Z"]],
    [policy(0, 0, 1), ["2026-03-10T08:00:00Z"]],
  ])("%j keeps %j out of this week's, this month's and today's snapshots", (p, keep) => {
    const result = run(["2026-03-10T08:00:00Z", "2026-03-10T07:00:00Z"], p, "2026-03-10T12:00:00Z");
    expect(result.keep).toEqual(keep);
    expect(result.destroy).toEqual(keep.length ? ["2026-03-10T07:00:00Z"] : ["2026-03-10T07:00:00Z", "2026-03-10T08:00:00Z"]);
  });
});

describe("what is never touched", () => {
  it("held automatic, manual and other snapshots are in no list", () => {
    const result = selectPrune(
      [
        snap("a-held", "automatic", true, "held"),
        snap("2020-01-01T00:00:00Z", "manual", false, "manual"),
        snap("2020-01-01T00:00:00Z", "manual", true, "manual-held"),
        snap("2020-01-01T00:00:00Z", "other", false, "other"),
        snap("2026-03-10T08:00:00Z"),
        snap("2020-01-01T00:00:00Z"),
      ],
      policy(1, 0, 0),
      new Date("2026-03-10T12:00:00Z"),
      new Set(["held", "manual", "other"]),
    );
    expect(result).toEqual({ keep: ["2026-03-10T08:00:00Z"], destroy: ["2020-01-01T00:00:00Z"], skippedViewed: [] });
  });

  it("a held snapshot does not take the place of the period's newest unheld one", () => {
    const result = selectPrune(
      [snap("2026-03-10T09:00:00Z", "automatic", true, "held-newer"), snap("2026-03-10T08:00:00Z")],
      policy(1, 0, 0),
      new Date("2026-03-10T12:00:00Z"),
      none,
    );
    expect(result).toEqual({ keep: ["2026-03-10T08:00:00Z"], destroy: [], skippedViewed: [] });
  });
});

describe("viewed snapshots", () => {
  const snaps = [snap("2026-03-10T08:00:00Z"), snap("2026-03-01T08:00:00Z"), snap("2026-02-01T08:00:00Z")];
  const now = new Date("2026-03-10T12:00:00Z");

  it("is skipped while viewed and destroyed at the next prune without the view", () => {
    const first = selectPrune(snaps, policy(1, 0, 0), now, new Set(["2026-03-01T08:00:00Z"]));
    expect(first).toEqual({
      keep: ["2026-03-10T08:00:00Z"],
      destroy: ["2026-02-01T08:00:00Z"],
      skippedViewed: ["2026-03-01T08:00:00Z"],
    });
    const next = selectPrune(snaps, policy(1, 0, 0), now, none);
    expect(next).toEqual({
      keep: ["2026-03-10T08:00:00Z"],
      destroy: ["2026-02-01T08:00:00Z", "2026-03-01T08:00:00Z"],
      skippedViewed: [],
    });
  });

  it("a viewed snapshot the policy keeps stays in keep", () => {
    const result = selectPrune(snaps, policy(1, 0, 0), now, new Set(["2026-03-10T08:00:00Z"]));
    expect(result.keep).toEqual(["2026-03-10T08:00:00Z"]);
    expect(result.skippedViewed).toEqual([]);
  });
});

describe("the snapshot just taken", () => {
  const old = ["2026-03-09T08:00:00Z", "2026-03-03T08:00:00Z", "2026-02-10T08:00:00Z", "2025-06-01T08:00:00Z"];
  it.each([policy(0, 0, 1), policy(1, 0, 0), policy(0, 1, 0), policy(7, 4, 6), policy(999, 999, 999)])("is kept under %j", (p) => {
    const result = run([...old, "2026-03-10T12:00:00Z"], p, "2026-03-10T12:00:00Z");
    expect(result.keep[0]).toBe("2026-03-10T12:00:00Z");
    expect(result.destroy).not.toContain("2026-03-10T12:00:00Z");
  });
});

describe("ordering, ties and clock skew", () => {
  it("keep is newest first and destroy oldest first", () => {
    const result = run(
      ["2026-03-05T00:00:00Z", "2026-03-08T00:00:00Z", "2026-03-06T00:00:00Z", "2026-03-10T00:00:00Z", "2026-03-04T00:00:00Z"],
      policy(3, 0, 0),
      "2026-03-10T12:00:00Z",
    );
    expect(result.keep).toEqual(["2026-03-10T00:00:00Z", "2026-03-08T00:00:00Z"]);
    expect(result.destroy).toEqual(["2026-03-04T00:00:00Z", "2026-03-05T00:00:00Z", "2026-03-06T00:00:00Z"]);
  });

  it("on equal creation times the greater name wins", () => {
    const at = "2026-03-10T08:00:00Z";
    const result = selectPrune(
      [snap(at, "automatic", false, "b"), snap(at, "automatic", false, "c"), snap(at, "automatic", false, "a")],
      policy(1, 0, 0),
      new Date("2026-03-10T12:00:00Z"),
      none,
    );
    expect(result).toEqual({ keep: ["c"], destroy: ["a", "b"], skippedViewed: [] });
  });

  it("a snapshot from the future counts as the current period", () => {
    const result = run(["2026-03-12T00:00:00Z", "2026-03-10T08:00:00Z"], policy(1, 0, 0), "2026-03-10T12:00:00Z");
    expect(result).toEqual({ keep: ["2026-03-12T00:00:00Z"], destroy: ["2026-03-10T08:00:00Z"], skippedViewed: [] });
  });

  it("no snapshots, nothing to do", () => {
    expect(run([], policy(7, 4, 6), "2026-03-10T12:00:00Z")).toEqual({ keep: [], destroy: [], skippedViewed: [] });
  });
});
