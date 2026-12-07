import type { Schedule } from "@notlost/contracts";
import { describe, expect, it } from "vitest";
import { latestOccurrence, localToInstant, nextOccurrence } from "./occurrences.ts";

const UTC = "UTC";
const WARSAW = "Europe/Warsaw";

const next = (schedule: Schedule, after: string, timeZone = UTC): string | undefined =>
  nextOccurrence(schedule, new Date(after), timeZone)?.toISOString();
const latest = (schedule: Schedule, atOrBefore: string, timeZone = UTC): string | undefined =>
  latestOccurrence(schedule, new Date(atOrBefore), timeZone)?.toISOString();

const daily = (time: string): Schedule => ({ kind: "daily", time });
const weekly = (weekdays: number[], time: string): Schedule => ({ kind: "weekly", weekdays, time });
const monthly = (day: number, time: string): Schedule => ({ kind: "monthly", day, time });

describe("occurrences in UTC", () => {
  it("finds the next daily time strictly after and the latest at or before", () => {
    const schedule = daily("02:00");
    expect(next(schedule, "2026-03-10T01:59:59.999Z")).toBe("2026-03-10T02:00:00.000Z");
    expect(next(schedule, "2026-03-10T02:00:00.000Z")).toBe("2026-03-11T02:00:00.000Z");
    expect(latest(schedule, "2026-03-10T02:00:00.000Z")).toBe("2026-03-10T02:00:00.000Z");
    expect(latest(schedule, "2026-03-10T01:59:59.999Z")).toBe("2026-03-09T02:00:00.000Z");
  });

  it("crosses the year end", () => {
    expect(next(daily("23:30"), "2026-12-31T23:30:00.000Z")).toBe("2027-01-01T23:30:00.000Z");
    expect(latest(daily("23:30"), "2027-01-01T00:00:00.000Z")).toBe("2026-12-31T23:30:00.000Z");
    // 2026-12-29 is a Tuesday, 2027-01-04 a Monday.
    expect(next(weekly([1], "02:00"), "2026-12-29T00:00:00.000Z")).toBe("2027-01-04T02:00:00.000Z");
    expect(latest(weekly([1], "02:00"), "2027-01-03T00:00:00.000Z")).toBe("2026-12-28T02:00:00.000Z");
  });

  it("finds weekly times on the chosen weekdays only", () => {
    // 2026-03-10 is a Tuesday.
    const schedule = weekly([1, 5], "02:00");
    expect(next(schedule, "2026-03-10T00:00:00.000Z")).toBe("2026-03-13T02:00:00.000Z");
    expect(next(schedule, "2026-03-13T02:00:00.000Z")).toBe("2026-03-16T02:00:00.000Z");
    expect(latest(schedule, "2026-03-10T00:00:00.000Z")).toBe("2026-03-09T02:00:00.000Z");
    expect(latest(schedule, "2026-03-09T01:00:00.000Z")).toBe("2026-03-06T02:00:00.000Z");
    expect(next(weekly([7], "00:00"), "2026-03-10T00:00:00.000Z")).toBe("2026-03-15T00:00:00.000Z");
  });

  it("finds monthly times on the chosen day, across month and year ends", () => {
    expect(next(monthly(28, "02:00"), "2026-12-28T02:00:00.000Z")).toBe("2027-01-28T02:00:00.000Z");
    expect(next(monthly(28, "02:00"), "2027-01-28T02:00:00.000Z")).toBe("2027-02-28T02:00:00.000Z");
    expect(next(monthly(28, "02:00"), "2026-12-28T01:59:00.000Z")).toBe("2026-12-28T02:00:00.000Z");
    expect(latest(monthly(28, "02:00"), "2027-01-28T01:59:00.000Z")).toBe("2026-12-28T02:00:00.000Z");
    expect(latest(monthly(1, "02:00"), "2027-01-01T01:00:00.000Z")).toBe("2026-12-01T02:00:00.000Z");
    expect(latest(monthly(1, "02:00"), "2027-03-01T02:00:00.000Z")).toBe("2027-03-01T02:00:00.000Z");
    expect(next(monthly(15, "12:00"), "2027-02-16T00:00:00.000Z")).toBe("2027-03-15T12:00:00.000Z");
  });
});

describe("occurrences in Europe/Warsaw", () => {
  it("reads the time in the zone, in winter and in summer", () => {
    expect(next(daily("02:00"), "2027-01-14T12:00:00.000Z", WARSAW)).toBe("2027-01-15T01:00:00.000Z");
    expect(next(daily("02:00"), "2027-07-14T12:00:00.000Z", WARSAW)).toBe("2027-07-15T00:00:00.000Z");
    // Monday 00:30 in Warsaw is Sunday 23:30 UTC: the weekday is the local one.
    expect(next(weekly([1], "00:30"), "2027-01-01T00:00:00.000Z", WARSAW)).toBe("2027-01-03T23:30:00.000Z");
    expect(next(monthly(1, "00:30"), "2026-12-15T00:00:00.000Z", WARSAW)).toBe("2026-12-31T23:30:00.000Z");
  });

  it("runs a time in the spring gap shifted by the gap", () => {
    // 2027-03-28: 02:00 CET jumps to 03:00 CEST, so 02:30 doesn't exist and runs at 03:30 CEST.
    const schedule = daily("02:30");
    expect(next(schedule, "2027-03-27T12:00:00.000Z", WARSAW)).toBe("2027-03-28T01:30:00.000Z");
    expect(next(schedule, "2027-03-28T01:00:00.000Z", WARSAW)).toBe("2027-03-28T01:30:00.000Z");
    expect(next(schedule, "2027-03-28T01:30:00.000Z", WARSAW)).toBe("2027-03-29T00:30:00.000Z");
    expect(latest(schedule, "2027-03-28T01:30:00.000Z", WARSAW)).toBe("2027-03-28T01:30:00.000Z");
    expect(latest(schedule, "2027-03-28T01:29:59.999Z", WARSAW)).toBe("2027-03-27T01:30:00.000Z");
    expect(localToInstant(Date.UTC(2027, 2, 28, 2, 30), WARSAW)).toBe(Date.parse("2027-03-28T01:30:00.000Z"));
  });

  it("runs a time in the fall overlap once, at its first occurrence", () => {
    // 2027-10-31: 03:00 CEST goes back to 02:00 CET, so 02:30 happens at 00:30 and 01:30 UTC.
    const schedule = daily("02:30");
    expect(next(schedule, "2027-10-30T12:00:00.000Z", WARSAW)).toBe("2027-10-31T00:30:00.000Z");
    expect(next(schedule, "2027-10-31T00:30:00.000Z", WARSAW)).toBe("2027-11-01T01:30:00.000Z");
    expect(next(schedule, "2027-10-31T01:00:00.000Z", WARSAW)).toBe("2027-11-01T01:30:00.000Z");
    expect(latest(schedule, "2027-10-31T01:30:00.000Z", WARSAW)).toBe("2027-10-31T00:30:00.000Z");
    expect(latest(schedule, "2027-10-31T00:29:59.999Z", WARSAW)).toBe("2027-10-30T00:30:00.000Z");
    expect(localToInstant(Date.UTC(2027, 9, 31, 2, 30), WARSAW)).toBe(Date.parse("2027-10-31T00:30:00.000Z"));
  });

  it("keeps times outside the transitions on their own offsets", () => {
    expect(next(daily("01:59"), "2027-03-27T12:00:00.000Z", WARSAW)).toBe("2027-03-28T00:59:00.000Z");
    expect(next(daily("03:00"), "2027-03-27T12:00:00.000Z", WARSAW)).toBe("2027-03-28T01:00:00.000Z");
    expect(next(daily("03:00"), "2027-10-30T12:00:00.000Z", WARSAW)).toBe("2027-10-31T02:00:00.000Z");
    expect(next(daily("01:59"), "2027-10-30T12:00:00.000Z", WARSAW)).toBe("2027-10-30T23:59:00.000Z");
  });
});
