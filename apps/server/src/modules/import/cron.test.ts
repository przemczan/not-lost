import { scheduleSchema } from "@notlost/contracts";
import { describe, expect, it } from "vitest";
import { cronToSchedule } from "./cron.ts";

const TAIL = "/opt/nas-sync/sync-to-usb.sh --yes --device 2-1 >> /var/log/nas-sync.log 2>&1 # nas-sync-device:2-1";

describe("cronToSchedule", () => {
  it.each([
    ["0 2 * * *", { kind: "daily", time: "02:00" }],
    ["30 23 * * *", { kind: "daily", time: "23:30" }],
    ["05 4 * * *", { kind: "daily", time: "04:05" }],
    ["0 2 * * 1", { kind: "weekly", weekdays: [1], time: "02:00" }],
    ["0 2 * * 0", { kind: "weekly", weekdays: [7], time: "02:00" }],
    ["0 2 * * 7", { kind: "weekly", weekdays: [7], time: "02:00" }],
    ["0 2 * * 0,7", { kind: "weekly", weekdays: [7], time: "02:00" }],
    ["0 2 * * 4,1", { kind: "weekly", weekdays: [1, 4], time: "02:00" }],
    ["0 2 * * 1-5", { kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "02:00" }],
    ["0 2 * * 5-7", { kind: "weekly", weekdays: [5, 6, 7], time: "02:00" }],
    ["0 2 * * 0-2", { kind: "weekly", weekdays: [1, 2, 7], time: "02:00" }],
    ["0 2 * * 1-2,5", { kind: "weekly", weekdays: [1, 2, 5], time: "02:00" }],
    ["0 2 * * Mon,WED,fri", { kind: "weekly", weekdays: [1, 3, 5], time: "02:00" }],
    ["0 2 * * mon-fri", { kind: "weekly", weekdays: [1, 2, 3, 4, 5], time: "02:00" }],
    ["0 2 1 * *", { kind: "monthly", day: 1, time: "02:00" }],
    ["15 3 28 * *", { kind: "monthly", day: 28, time: "03:15" }],
  ])("converts %s", (fields, schedule) => {
    const converted = cronToSchedule(`${fields} ${TAIL}`);

    expect(converted).toEqual({ ok: true, schedule });
    expect(scheduleSchema.safeParse(converted.ok ? converted.schedule : null).success).toBe(true);
  });

  it.each([
    ["@daily", "isn't a form"],
    ["*/15 2 * * *", "more than one time"],
    ["0 */2 * * *", "more than one time"],
    ["0,30 2 * * *", "more than one time"],
    ["0 2-4 * * *", "more than one time"],
    ["60 2 * * *", "isn't valid"],
    ["0 24 * * *", "isn't valid"],
    ["* 2 * * *", "more than one time"],
    ["0 2 * 1 *", "some months"],
    ["0 2 * jan *", "some months"],
    ["0 2 29 * *", "Day 29 isn't in every month"],
    ["0 2 31 * *", "Day 31 isn't in every month"],
    ["0 2 0 * *", "more than one day"],
    ["0 2 1,15 * *", "more than one day"],
    ["0 2 1-7 * *", "more than one day"],
    ["0 2 1 * 1", "both a day of the month and weekdays"],
    ["0 2 * * 1-7/2", "plain list or range"],
    ["0 2 * * 8", "plain list or range"],
    ["0 2 * * sat-mon", "plain list or range"],
    ["0 2 * * fri-sun", "plain list or range"],
    ["0 2 * * 5-1", "plain list or range"],
    ["0 2 * * monday", "plain list or range"],
    ["0 2 * * 1,", "plain list or range"],
  ])("doesn't convert %s", (fields, reason) => {
    const converted = cronToSchedule(`${fields} ${TAIL}`);

    expect(converted).toEqual({ ok: false, reason: expect.stringContaining(reason) });
  });

  it("needs five fields", () => {
    expect(cronToSchedule("0 2 * *")).toEqual({ ok: false, reason: "It doesn't have five schedule fields." });
  });
});
