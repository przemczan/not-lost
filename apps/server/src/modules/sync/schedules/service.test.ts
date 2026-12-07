import type { Schedule } from "@notlost/contracts";
import { IN_MEMORY, insertDisk, insertSyncJob, insertSyncRun, migrate, openDatabase, type Database } from "@notlost/core";
import { beforeEach, describe, expect, it } from "vitest";
import { createScheduleService, type ScheduleService } from "./service.ts";

const SET_AT = "2026-03-01T00:00:00.000Z";

let database: Database;
let now: Date;

function addDisk(id: string): void {
  insertDisk(
    database.db,
    {
      id,
      label: `Disk ${id}`,
      usbVendor: "0781",
      usbProduct: "5583",
      usbSerial: id,
      usbPort: "2-1",
      usbModel: null,
      sizeBytes: null,
      poolName: id,
      poolGuid: id,
    },
    SET_AT,
  );
}

function addJob(
  id: string,
  options: { name?: string; diskId?: string; schedule?: Schedule | null; enabled?: boolean; scheduleSetAt?: string | null } = {},
): void {
  insertSyncJob(database.db, {
    share: { id: `s-${id}`, address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: SET_AT, updatedAt: SET_AT },
    job: {
      id,
      name: options.name ?? id,
      shareId: `s-${id}`,
      sourceSubpath: "",
      diskId: options.diskId ?? "d1",
      destinationPath: `backups/${id}`,
      excludes: [],
      enabled: options.enabled ?? true,
      schedule: options.schedule === undefined ? { kind: "daily", time: "02:00" } : options.schedule,
      scheduleSetAt: options.scheduleSetAt === undefined ? SET_AT : options.scheduleSetAt,
      createdAt: SET_AT,
      updatedAt: SET_AT,
    },
  });
}

function addScheduledRun(id: string, jobId: string, scheduledFor: string): void {
  insertSyncRun(database.db, {
    id,
    jobId,
    jobName: jobId,
    diskId: "d1",
    diskLabel: "Disk d1",
    trigger: "schedule",
    status: "succeeded",
    queuedAt: scheduledFor,
    scheduledFor,
  });
}

function service(timeZone = "UTC"): ScheduleService {
  return createScheduleService({ database, clock: () => now, timeZone });
}

beforeEach(() => {
  database = openDatabase(IN_MEMORY);
  migrate(database);
  addDisk("d1");
  addDisk("d2");
  now = new Date("2026-03-10T12:00:00.000Z");
});

describe("the schedule service", () => {
  it("gives its time zone and reads times in it", () => {
    addJob("j1");
    expect(service().timeZone).toBe("UTC");
    expect(service().nextRun("j1")).toBe("2026-03-11T02:00:00.000Z");
    expect(service("Europe/Warsaw").timeZone).toBe("Europe/Warsaw");
    expect(service("Europe/Warsaw").nextRun("j1")).toBe("2026-03-11T01:00:00.000Z");
  });

  it("has no next run for a disabled job, a job without a schedule, an unknown job or a stored schedule that isn't valid", () => {
    addJob("disabled", { enabled: false });
    addJob("none", { schedule: null });
    addJob("invalid", { schedule: { kind: "daily", time: "25:00" } });
    const schedules = service();
    expect(schedules.nextRun("disabled")).toBeNull();
    expect(schedules.nextRun("none")).toBeNull();
    expect(schedules.nextRun("nope")).toBeNull();
    expect(schedules.nextRun("invalid")).toBeNull();
    expect(schedules.upcoming()).toEqual([]);
    expect(schedules.nextDueAfter(now)).toBeNull();
    expect(schedules.due(new Date("2026-03-11T03:00:00.000Z"))).toEqual([]);
  });

  it("gives the soonest next run of a disk", () => {
    addJob("late", { schedule: { kind: "daily", time: "22:00" } });
    addJob("soon", { schedule: { kind: "daily", time: "13:00" } });
    addJob("other-disk", { diskId: "d2", schedule: { kind: "daily", time: "12:30" } });
    const schedules = service();
    expect(schedules.nextForDisk("d1")).toEqual({ jobId: "soon", at: "2026-03-10T13:00:00.000Z" });
    expect(schedules.nextForDisk("d2")).toEqual({ jobId: "other-disk", at: "2026-03-10T12:30:00.000Z" });
    expect(schedules.nextForDisk("d3")).toBeNull();
  });

  it("lists the upcoming runs soonest first, then by name, on a disk and up to a limit", () => {
    addJob("j1", { name: "Zeta", schedule: { kind: "daily", time: "13:00" } });
    addJob("j2", { name: "alpha", schedule: { kind: "daily", time: "13:00" } });
    addJob("j3", { name: "Beta", diskId: "d2", schedule: { kind: "daily", time: "12:30" } });
    addJob("j4", { name: "Gamma", schedule: { kind: "weekly", weekdays: [1], time: "00:00" } });
    addJob("j5", { name: "Off", enabled: false });
    const schedules = service();

    expect(schedules.upcoming()).toEqual([
      { jobId: "j3", jobName: "Beta", diskId: "d2", at: "2026-03-10T12:30:00.000Z" },
      { jobId: "j2", jobName: "alpha", diskId: "d1", at: "2026-03-10T13:00:00.000Z" },
      { jobId: "j1", jobName: "Zeta", diskId: "d1", at: "2026-03-10T13:00:00.000Z" },
      { jobId: "j4", jobName: "Gamma", diskId: "d1", at: "2026-03-16T00:00:00.000Z" },
    ]);
    expect(schedules.upcoming({ diskId: "d1" }).map((run) => run.jobId)).toEqual(["j2", "j1", "j4"]);
    expect(schedules.upcoming({ diskId: "d2" }).map((run) => run.jobId)).toEqual(["j3"]);
    expect(schedules.upcoming({ limit: 2 }).map((run) => run.jobId)).toEqual(["j3", "j2"]);
    expect(schedules.upcoming({ diskId: "d1", limit: 1 }).map((run) => run.jobId)).toEqual(["j2"]);
    expect(schedules.nextDueAfter(now)?.toISOString()).toBe("2026-03-10T12:30:00.000Z");
  });

  it("lists at most 10 upcoming runs by default", () => {
    for (let index = 0; index < 12; index += 1) addJob(`j${String(index).padStart(2, "0")}`);
    expect(service().upcoming()).toHaveLength(10);
  });

  it("follows the clock", () => {
    addJob("j1");
    const schedules = service();
    expect(schedules.nextRun("j1")).toBe("2026-03-11T02:00:00.000Z");
    now = new Date("2026-03-11T02:00:00.000Z");
    expect(schedules.nextRun("j1")).toBe("2026-03-12T02:00:00.000Z");
  });

  describe("due times", () => {
    it("gives the latest time not handled yet, and none at or before the baseline", () => {
      addJob("j1");
      const schedules = service();
      expect(schedules.due(new Date("2026-03-10T03:00:00.000Z"))).toEqual([
        { jobId: "j1", jobName: "j1", diskId: "d1", scheduledFor: new Date("2026-03-10T02:00:00.000Z"), tooLate: false },
      ]);

      addScheduledRun("r1", "j1", "2026-03-10T02:00:00.000Z");
      expect(schedules.due(new Date("2026-03-10T03:00:00.000Z"))).toEqual([]);
      expect(schedules.due(new Date("2026-03-11T02:00:00.000Z")).map((due) => due.scheduledFor.toISOString())).toEqual([
        "2026-03-11T02:00:00.000Z",
      ]);
    });

    it("never gives a time at or before the schedule was set", () => {
      addJob("j1", { scheduleSetAt: "2026-03-10T02:00:00.000Z" });
      addJob("j2", { scheduleSetAt: "2026-03-10T01:59:00.000Z" });
      expect(
        service()
          .due(new Date("2026-03-10T03:00:00.000Z"))
          .map((due) => due.jobId),
      ).toEqual(["j2"]);
    });

    it("counts a time 12 hours late or later as too late", () => {
      addJob("j1");
      const schedules = service();
      const tooLate = (at: string): boolean | undefined => schedules.due(new Date(at))[0]?.tooLate;
      expect(tooLate("2026-03-10T13:59:59.999Z")).toBe(false);
      expect(tooLate("2026-03-10T14:00:00.000Z")).toBe(true);
      expect(tooLate("2026-03-11T01:59:59.999Z")).toBe(true);
      expect(tooLate("2026-03-11T02:00:00.000Z")).toBe(false);
    });

    it("lists due jobs by due time, then by name", () => {
      addJob("j1", { name: "Zeta", schedule: { kind: "daily", time: "02:00" } });
      addJob("j2", { name: "Alpha", schedule: { kind: "daily", time: "02:00" } });
      addJob("j3", { name: "Early", schedule: { kind: "daily", time: "01:00" } });
      expect(
        service()
          .due(new Date("2026-03-10T03:00:00.000Z"))
          .map((due) => due.jobName),
      ).toEqual(["Early", "Alpha", "Zeta"]);
    });
  });
});
