import { describe, expect, it } from "vitest";
import {
  auditEntrySchema,
  auditQuerySchema,
  createJobBodySchema,
  errorBodySchema,
  healthRoute,
  healthSchema,
  jobFieldOfPath,
  normalizeSchedule,
  noticeSummarySchema,
  scheduleSchema,
  scheduleTimelineQuerySchema,
  sessionStateSchema,
  signInPausedBodySchema,
  signInRequestSchema,
  updateJobBodySchema,
  upcomingRunsQuerySchema,
  wrongPasswordBodySchema,
} from "./index.ts";

describe("health contract", () => {
  it("describes GET /api/health", () => {
    expect(healthRoute.method).toBe("GET");
    expect(healthRoute.path).toBe("/api/health");
  });

  it("accepts the ok status and nothing else", () => {
    expect(healthSchema.parse({ status: "ok" })).toEqual({ status: "ok" });
    expect(healthSchema.safeParse({ status: "down" }).success).toBe(false);
    expect(healthSchema.safeParse({ status: "ok", extra: 1 }).success).toBe(false);
  });
});

describe("error body", () => {
  it("needs a code and a message", () => {
    expect(errorBodySchema.parse({ code: "not-found", message: "Not found." })).toEqual({ code: "not-found", message: "Not found." });
    expect(errorBodySchema.safeParse({ code: "not-found" }).success).toBe(false);
  });
});

describe("session contract", () => {
  it("parses the session state", () => {
    const state = { signedIn: false, pausedUntil: "2026-01-01T10:15:00.000Z", passwordSet: true, timeZone: "Europe/Warsaw" };
    expect(sessionStateSchema.parse(state)).toEqual(state);
    expect(sessionStateSchema.safeParse({ ...state, pausedUntil: "soon" }).success).toBe(false);
    expect(sessionStateSchema.safeParse({ ...state, timeZone: undefined }).success).toBe(false);
    expect(sessionStateSchema.safeParse({ signedIn: true }).success).toBe(false);
  });

  it("needs a password to sign in", () => {
    expect(signInRequestSchema.parse({ password: "x" })).toEqual({ password: "x" });
    expect(signInRequestSchema.safeParse({ password: "" }).success).toBe(false);
    expect(signInRequestSchema.safeParse({}).success).toBe(false);
  });

  it("describes the sign-in errors", () => {
    expect(wrongPasswordBodySchema.parse({ code: "wrong-password", message: "No.", triesLeft: 3 }).triesLeft).toBe(3);
    expect(wrongPasswordBodySchema.safeParse({ code: "wrong-password", message: "No." }).success).toBe(false);
    expect(
      signInPausedBodySchema.safeParse({ code: "sign-in-paused", message: "Wait.", pausedUntil: "2026-01-01T10:15:00.000Z" }).success,
    ).toBe(true);
    expect(signInPausedBodySchema.safeParse({ code: "sign-in-paused", message: "Wait." }).success).toBe(false);
  });
});

describe("audit contract", () => {
  const entry = {
    id: 1,
    at: "2026-01-01T10:00:00.000Z",
    who: "admin",
    action: "snapshot-remove",
    disk: { id: "d1", name: "Backup" },
    pool: { id: "p1", name: "backup" },
    result: "succeeded",
    detail: "Removed snapshot 2025-12-31",
  };

  it("parses an entry, with or without a disk or a pool", () => {
    expect(auditEntrySchema.parse(entry)).toEqual(entry);
    expect(auditEntrySchema.parse({ ...entry, disk: null }).disk).toBeNull();
    expect(auditEntrySchema.parse({ ...entry, pool: null }).pool).toBeNull();
  });

  it("rejects an unknown action or result", () => {
    expect(auditEntrySchema.safeParse({ ...entry, action: "format-disk" }).success).toBe(false);
    expect(auditEntrySchema.safeParse({ ...entry, result: "maybe" }).success).toBe(false);
  });

  it("reads the page and filter from the query", () => {
    expect(auditQuerySchema.parse({})).toEqual({ page: 1 });
    expect(auditQuerySchema.parse({ page: "2", diskId: "d1" })).toEqual({ page: 2, diskId: "d1" });
    expect(auditQuerySchema.safeParse({ page: "0" }).success).toBe(false);
  });
});

describe("notices contract", () => {
  it("counts unseen notices", () => {
    expect(noticeSummarySchema.parse({ unseen: 2 })).toEqual({ unseen: 2 });
    expect(noticeSummarySchema.safeParse({ unseen: -1 }).success).toBe(false);
  });
});

function scheduleIssuePaths(value: unknown): string[] {
  const parsed = scheduleSchema.safeParse(value);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path.join("."));
}

const timelineIssues = (query: object) => scheduleTimelineQuerySchema.safeParse(query).error?.issues ?? [];

describe("schedule contract", () => {
  it("accepts daily, weekly and monthly schedules", () => {
    expect(scheduleSchema.parse({ kind: "daily", time: "00:00" })).toEqual({ kind: "daily", time: "00:00" });
    expect(scheduleSchema.parse({ kind: "daily", time: "23:59" }).time).toBe("23:59");
    expect(scheduleSchema.parse({ kind: "weekly", weekdays: [7, 1], time: "02:00" })).toEqual({
      kind: "weekly",
      weekdays: [7, 1],
      time: "02:00",
    });
    expect(scheduleSchema.parse({ kind: "monthly", day: 1, time: "02:00" })).toEqual({
      kind: "monthly",
      day: 1,
      time: "02:00",
    });
    expect(scheduleSchema.parse({ kind: "monthly", day: 28, time: "02:00" })).toMatchObject({ day: 28 });
  });

  it("refuses a time that isn't HH:MM on a 24-hour clock", () => {
    for (const time of ["24:00", "2:00", "02:60", "02:00:00", "", "noon"]) {
      expect(scheduleIssuePaths({ kind: "daily", time }), time).toEqual(["time"]);
    }
  });

  it("refuses no weekdays, a weekday out of range and a repeated weekday", () => {
    expect(scheduleIssuePaths({ kind: "weekly", weekdays: [], time: "02:00" })).toEqual(["weekdays"]);
    expect(scheduleIssuePaths({ kind: "weekly", weekdays: [8], time: "02:00" })).toEqual(["weekdays.0"]);
    expect(scheduleIssuePaths({ kind: "weekly", weekdays: [0], time: "02:00" })).toEqual(["weekdays.0"]);
    expect(scheduleIssuePaths({ kind: "weekly", weekdays: [1.5], time: "02:00" })).toEqual(["weekdays.0"]);
    expect(scheduleIssuePaths({ kind: "weekly", weekdays: [1, 1], time: "02:00" })).toEqual(["weekdays"]);
  });

  it("refuses a monthly day outside 1 to 28", () => {
    expect(scheduleIssuePaths({ kind: "monthly", day: 0, time: "02:00" })).toEqual(["day"]);
    expect(scheduleIssuePaths({ kind: "monthly", day: 29, time: "02:00" })).toEqual(["day"]);
    expect(scheduleIssuePaths({ kind: "monthly", day: 31, time: "02:00" })).toEqual(["day"]);
  });

  it("refuses an unknown kind and fields of another kind", () => {
    expect(scheduleSchema.safeParse({ kind: "hourly", time: "02:00" }).success).toBe(false);
    expect(scheduleSchema.safeParse({ kind: "daily", time: "02:00", day: 3 }).success).toBe(false);
    expect(scheduleSchema.safeParse({ kind: "monthly", time: "02:00" }).success).toBe(false);
  });

  it("normalizes a weekly schedule by sorting its weekdays and leaves the others as they are", () => {
    expect(normalizeSchedule({ kind: "weekly", weekdays: [7, 3, 1], time: "02:00" })).toEqual({
      kind: "weekly",
      weekdays: [1, 3, 7],
      time: "02:00",
    });
    const monthly = { kind: "monthly", day: 5, time: "02:00" } as const;
    expect(normalizeSchedule(monthly)).toEqual(monthly);
  });

  it("names the form field of a validation issue's path", () => {
    expect(jobFieldOfPath(["name"])).toBe("name");
    expect(jobFieldOfPath(["schedule", "time"])).toBe("schedule.time");
    expect(jobFieldOfPath(["schedule", "weekdays", 0])).toBe("schedule.weekdays");
    expect(jobFieldOfPath(["schedule", "day"])).toBe("schedule.day");
    expect(jobFieldOfPath(["schedule", "kind"])).toBe("schedule");
    expect(jobFieldOfPath(["schedule"])).toBe("schedule");
    expect(jobFieldOfPath(["password"])).toBe("password");
    expect(jobFieldOfPath(["nope"])).toBeUndefined();
    expect(jobFieldOfPath([])).toBeUndefined();
  });

  it("defaults a new job's schedule to None and its automatic snapshots to on, and lets an edit set, clear or keep it", () => {
    const job = {
      name: "Photos",
      address: "//nas/photos",
      username: "me",
      password: "secret",
      sourceSubpath: "",
      poolId: "p1",
      destinationPath: "photos",
      mirror: true,
      excludes: [],
      enabled: true,
    };
    expect(createJobBodySchema.parse(job).schedule).toBeNull();
    expect(createJobBodySchema.parse(job).automaticSnapshots).toBe(true);
    expect(createJobBodySchema.parse({ ...job, automaticSnapshots: false }).automaticSnapshots).toBe(false);
    expect(updateJobBodySchema.parse({}).automaticSnapshots).toBeUndefined();
    expect(createJobBodySchema.parse({ ...job, schedule: { kind: "daily", time: "02:00" } }).schedule).toEqual({
      kind: "daily",
      time: "02:00",
    });
    expect(createJobBodySchema.safeParse({ ...job, schedule: { kind: "daily", time: "2:00" } }).success).toBe(false);
    expect(updateJobBodySchema.parse({}).schedule).toBeUndefined();
    expect(updateJobBodySchema.parse({ schedule: null }).schedule).toBeNull();
  });

  it("reads the upcoming runs query with a default and maximum limit", () => {
    expect(upcomingRunsQuerySchema.parse({})).toEqual({ limit: 10 });
    expect(upcomingRunsQuerySchema.parse({ diskId: "d1", limit: "3" })).toEqual({ diskId: "d1", limit: 3 });
    expect(upcomingRunsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(upcomingRunsQuerySchema.safeParse({ limit: "101" }).success).toBe(false);
  });

  it("reads the schedule timeline query: a window that ends after it starts, at most 8 days long", () => {
    const week = { from: "2026-03-09T00:00:00.000Z", to: "2026-03-16T00:00:00.000Z" };
    expect(scheduleTimelineQuerySchema.parse(week)).toEqual(week);
    expect(scheduleTimelineQuerySchema.parse({ ...week, diskId: "d1" })).toEqual({ ...week, diskId: "d1" });
    expect(scheduleTimelineQuerySchema.parse({ from: week.from, to: "2026-03-17T00:00:00Z" }).to).toBe("2026-03-17T00:00:00Z");

    expect(timelineIssues({ from: week.to, to: week.from })).toEqual([
      expect.objectContaining({ path: ["to"], message: "The window must end after it starts." }),
    ]);
    expect(timelineIssues({ from: week.from, to: week.from })).toEqual([expect.objectContaining({ path: ["to"] })]);
    expect(timelineIssues({ from: week.from, to: "2026-03-17T00:00:00.001Z" })).toEqual([
      expect.objectContaining({ path: ["to"], message: "The window can be at most 8 days long." }),
    ]);
    expect(timelineIssues({ from: "2026-03-09", to: week.to })).toEqual([expect.objectContaining({ path: ["from"] })]);
    expect(timelineIssues({ from: week.from, to: "next week" })).toEqual([expect.objectContaining({ path: ["to"] })]);
    expect(scheduleTimelineQuerySchema.safeParse({ to: week.to }).success).toBe(false);
    expect(scheduleTimelineQuerySchema.safeParse({ ...week, diskId: "" }).success).toBe(false);
  });
});
