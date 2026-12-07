import { describe, expect, it } from "vitest";
import { makeEndedRun } from "./test-helpers.ts";
import { describeSchedule, runOutcomeText } from "./sync-labels.ts";

describe("describeSchedule", () => {
  it("says None without a schedule", () => {
    expect(describeSchedule(null)).toBe("None");
  });

  it("says a daily schedule's time", () => {
    expect(describeSchedule({ kind: "daily", time: "02:00" })).toBe("Daily at 02:00");
  });

  it("lists a weekly schedule's weekdays, Monday first", () => {
    expect(describeSchedule({ kind: "weekly", weekdays: [1, 4], time: "02:00" })).toBe("Mon, Thu at 02:00");
    expect(describeSchedule({ kind: "weekly", weekdays: [7], time: "23:30" })).toBe("Sun at 23:30");
  });

  it("says a monthly schedule's day", () => {
    expect(describeSchedule({ kind: "monthly", day: 15, time: "02:00" })).toBe("Monthly on day 15 at 02:00");
  });
});

describe("runOutcomeText", () => {
  it("says why a run was skipped", () => {
    expect(runOutcomeText(makeEndedRun({ status: "skipped", skipReason: "missed" }))).toBe("Missed while NotLost was stopped");
    expect(runOutcomeText(makeEndedRun({ status: "skipped", skipReason: "already-running" }))).toBe("Already running");
  });
});
