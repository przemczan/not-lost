import type { Schedule } from "@notlost/contracts";
import { asc, eq, syncRuns, updateSyncJob, type SyncRunRow } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createJobService } from "../jobs.ts";
import type { RunLogger } from "../runs/env.ts";
import { SCHEDULER_MAX_SLEEP_MS } from "../runs/limits.ts";
import { RunHarness } from "../runs/test-kit.ts";
import type { JobService } from "../types.ts";
import { startScheduler, type Scheduler, type SchedulerDeps } from "./scheduler.ts";
import { createScheduleService, type ScheduleService } from "./service.ts";
import { ManualTimers } from "./test-kit.ts";

const DAILY_2AM: Schedule = { kind: "daily", time: "02:00" };
const LONG_AGO = "2026-03-01T00:00:00.000Z";

let harness: RunHarness;
let timers: ManualTimers;
let now: Date;
let schedules: ScheduleService;
let jobs: JobService;
let warnings: unknown[];
let errors: unknown[];
let schedulers: Scheduler[];

const log: RunLogger = {
  warn: (fields: unknown) => void warnings.push(fields),
  error: (fields: unknown) => void errors.push(fields),
};

beforeEach(async () => {
  harness = await RunHarness.start();
  harness.addDisk("d1", "tank");
  timers = new ManualTimers();
  now = new Date("2026-03-10T05:00:00.000Z");
  schedules = createScheduleService({ database: harness.database, clock: () => now, timeZone: "UTC" });
  jobs = createJobService({
    database: harness.database,
    clock: () => now,
    audit: { record: () => undefined },
    encryptPassword: () => Promise.reject(new Error("No password is changed here.")),
    schedules,
  });
  warnings = [];
  errors = [];
  schedulers = [];
});

afterEach(async () => {
  for (const scheduler of schedulers) await scheduler.stop();
  await harness.close();
});

/** Starts a scheduler and waits for its first pass, which ends by setting the timer. */
async function start(overrides: Partial<SchedulerDeps> = {}): Promise<Scheduler> {
  const armed = timers.nextArm();
  const scheduler = startScheduler({
    sync: { ready: harness.runs.ready, runs: harness.runs },
    jobs,
    schedules,
    clock: () => now,
    timers,
    log,
    ...overrides,
  });
  schedulers.push(scheduler);
  await armed;
  return scheduler;
}

function scheduledJob(name: string, schedule: Schedule = DAILY_2AM, options: { setAt?: string; enabled?: boolean } = {}): string {
  const jobId = harness.addJob({ name });
  updateSyncJob(harness.database.db, jobId, {
    job: { schedule, scheduleSetAt: options.setAt ?? LONG_AGO, enabled: options.enabled ?? true },
  });
  return jobId;
}

function rows(jobId: string): SyncRunRow[] {
  return harness.database.db.select().from(syncRuns).where(eq(syncRuns.jobId, jobId)).orderBy(asc(syncRuns.queuedAt)).all();
}

/** Waits for every run the scheduler queued to end, so the harness closes cleanly. */
async function allEnded(jobId: string): Promise<void> {
  for (const row of rows(jobId)) await harness.ended(row.id);
}

describe("catching up at start", () => {
  it("runs a time missed by 3 hours, late", async () => {
    const jobId = scheduledJob("Photos");
    await start();

    const [row, ...more] = rows(jobId);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ trigger: "schedule", scheduledFor: "2026-03-10T02:00:00.000Z", dryRun: false, keepAwake: false });
    await expect(harness.ended(row?.id ?? "")).resolves.toMatchObject({ status: "succeeded", scheduledFor: "2026-03-10T02:00:00.000Z" });
  });

  it("records a time missed by exactly 12 hours as skipped missed, and it counts as a notice", async () => {
    const jobId = scheduledJob("Photos");
    now = new Date("2026-03-10T14:00:00.000Z");
    expect(harness.notices.unseenCount()).toBe(0);
    await start();

    expect(rows(jobId)).toEqual([
      expect.objectContaining({ trigger: "schedule", status: "skipped", errorCode: "missed", scheduledFor: "2026-03-10T02:00:00.000Z" }),
    ]);
    expect(harness.notices.unseenCount()).toBe(1);
  });

  it("records a time missed by more than 12 hours as skipped missed", async () => {
    const jobId = scheduledJob("Photos");
    now = new Date("2026-03-11T01:59:00.000Z");
    await start();
    expect(rows(jobId)).toEqual([
      expect.objectContaining({ status: "skipped", errorCode: "missed", scheduledFor: "2026-03-10T02:00:00.000Z" }),
    ]);
  });

  it("folds days of missed times into one row for the latest", async () => {
    const jobId = scheduledJob("Photos");
    const before = harness.insertRun(jobId, { status: "succeeded", trigger: "schedule", scheduledFor: "2026-03-07T02:00:00.000Z" });
    await start();

    const added = rows(jobId).filter((row) => row.id !== before);
    expect(added.map((row) => [row.scheduledFor, row.trigger])).toEqual([["2026-03-10T02:00:00.000Z", "schedule"]]);
    await allEnded(jobId);
  });

  it("handles a time once across ticks and restarts", async () => {
    const jobId = scheduledJob("Photos");
    const first = await start();
    await first.tick();
    await allEnded(jobId);
    await first.tick();
    await first.stop();

    await start();
    expect(rows(jobId)).toHaveLength(1);
  });

  it("never catches up a time before the schedule was set", async () => {
    const jobId = scheduledJob("Photos", DAILY_2AM, { setAt: "2026-03-10T03:00:00.000Z" });
    const scheduler = await start();
    expect(rows(jobId)).toEqual([]);

    now = new Date("2026-03-11T02:00:00.000Z");
    await scheduler.tick();
    expect(rows(jobId).map((row) => row.scheduledFor)).toEqual(["2026-03-11T02:00:00.000Z"]);
    await allEnded(jobId);
  });
});

describe("disabled jobs", () => {
  it("are never started, and enabling one doesn't catch up the times missed while disabled", async () => {
    const jobId = scheduledJob("Photos", DAILY_2AM, { enabled: false });
    const scheduler = await start();
    now = new Date("2026-03-12T05:00:00.000Z");
    await scheduler.tick();
    expect(rows(jobId)).toEqual([]);

    const armed = timers.nextArm();
    await jobs.update(jobId, { enabled: true });
    await armed;
    expect(rows(jobId)).toEqual([]);

    now = new Date("2026-03-13T02:00:00.000Z");
    await scheduler.tick();
    expect(rows(jobId).map((row) => row.scheduledFor)).toEqual(["2026-03-13T02:00:00.000Z"]);
    await allEnded(jobId);
  });
});

describe("overlap", () => {
  it("records a time that falls due while the job is busy as skipped already-running", async () => {
    harness.holdCopies();
    const jobId = scheduledJob("Photos", DAILY_2AM, { setAt: "2026-03-10T03:00:00.000Z" });
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });
    const scheduler = await start();

    now = new Date("2026-03-11T02:00:00.000Z");
    await scheduler.tick();
    expect(rows(jobId).find((row) => row.id !== run.id)).toMatchObject({
      trigger: "schedule",
      status: "skipped",
      errorCode: "already-running",
      scheduledFor: "2026-03-11T02:00:00.000Z",
    });

    (await harness.copy()).finish();
    await harness.ended(run.id);
  });

  it("queues jobs of one disk that fall due together by due time, then name", async () => {
    harness.holdCopies();
    const beta = scheduledJob("Beta");
    const alpha = scheduledJob("alpha");
    const early = scheduledJob("Zulu", { kind: "daily", time: "01:00" });
    await start();

    const [zuluRun, alphaRun, betaRun] = [early, alpha, beta].map((jobId) => rows(jobId)[0]?.id);
    const first = await harness.copy(0);
    expect(harness.runs.queue("d1")).toMatchObject({ running: { id: zuluRun }, queued: [{ id: alphaRun }, { id: betaRun }] });

    first.finish();
    for (const [index, runId] of [zuluRun, alphaRun, betaRun].entries()) {
      if (index > 0) (await harness.copy(index)).finish();
      await harness.ended(runId ?? "");
    }
  });
});

describe("the loop", () => {
  it("sets its timer for the next scheduled time and runs it when the timer fires", async () => {
    now = new Date("2026-03-10T05:59:30.000Z");
    const jobId = scheduledJob("Photos", { kind: "daily", time: "06:00" }, { setAt: "2026-03-10T05:00:00.000Z" });
    await start();
    expect(timers.delays).toEqual([30_000]);
    expect(rows(jobId)).toEqual([]);

    now = new Date("2026-03-10T06:00:00.000Z");
    await expect(timers.fire()).resolves.toBe(SCHEDULER_MAX_SLEEP_MS);
    expect(rows(jobId)).toEqual([expect.objectContaining({ trigger: "schedule", scheduledFor: "2026-03-10T06:00:00.000Z" })]);
    await allEnded(jobId);
  });

  it("wakes at least once a minute and catches a wall-clock jump", async () => {
    const jobId = scheduledJob("Photos", { kind: "daily", time: "06:00" }, { setAt: "2026-03-10T05:00:00.000Z" });
    await start();
    expect(timers.delays).toEqual([SCHEDULER_MAX_SLEEP_MS]);

    now = new Date("2026-03-10T08:00:00.000Z");
    await timers.fire();
    expect(rows(jobId)).toEqual([expect.objectContaining({ trigger: "schedule", scheduledFor: "2026-03-10T06:00:00.000Z" })]);
    await allEnded(jobId);
  });

  it("sets the timer again after a job is edited", async () => {
    now = new Date("2026-03-10T05:59:20.000Z");
    const jobId = scheduledJob("Photos", { kind: "daily", time: "23:00" }, { setAt: now.toISOString() });
    await start();
    expect(timers.delays).toEqual([SCHEDULER_MAX_SLEEP_MS]);

    const armed = timers.nextArm();
    await jobs.update(jobId, { schedule: { kind: "daily", time: "06:00" } });
    await expect(armed).resolves.toBe(40_000);
    expect(timers.delays).toEqual([40_000]);

    now = new Date("2026-03-10T06:00:00.000Z");
    await timers.fire();
    expect(rows(jobId).map((row) => row.scheduledFor)).toEqual(["2026-03-10T06:00:00.000Z"]);
    await allEnded(jobId);
  });

  it("ticks when poked", async () => {
    const scheduler = await start();
    const jobId = scheduledJob("Photos");
    const armed = timers.nextArm();
    scheduler.poke();
    await armed;
    expect(rows(jobId).map((row) => row.scheduledFor)).toEqual(["2026-03-10T02:00:00.000Z"]);
    await allEnded(jobId);
  });

  it("stops: no timer, and no runs after", async () => {
    const scheduler = await start();
    await scheduler.stop();
    expect(timers.delays).toEqual([]);

    const jobId = scheduledJob("Photos");
    scheduler.poke();
    await scheduler.tick();
    await jobs.update(jobId, { schedule: { kind: "daily", time: "03:00" } });
    expect(timers.delays).toEqual([]);
    expect(rows(jobId)).toEqual([]);
  });

  it("doesn't tick before the sync engine is ready", async () => {
    const jobId = scheduledJob("Photos");
    const ready = Promise.withResolvers<void>();
    const armed = timers.nextArm();
    const scheduler = startScheduler({
      sync: { ready: ready.promise, runs: harness.runs },
      jobs,
      schedules,
      clock: () => now,
      timers,
      log,
    });
    schedulers.push(scheduler);
    scheduler.poke();
    await new Promise((resolve) => setImmediate(resolve));
    expect(timers.delays).toEqual([]);
    expect(rows(jobId)).toEqual([]);

    ready.resolve();
    await armed;
    expect(rows(jobId)).toHaveLength(1);
    await allEnded(jobId);
  });

  it("logs and doesn't start when the sync engine never gets ready", async () => {
    const scheduler = startScheduler({
      sync: { ready: Promise.reject(new Error("no")), runs: harness.runs },
      jobs,
      schedules,
      clock: () => now,
      timers,
      log,
    });
    schedulers.push(scheduler);
    await new Promise((resolve) => setImmediate(resolve));
    expect(errors).toHaveLength(1);
    expect(timers.delays).toEqual([]);
  });
});

/** A schedule service that keeps calling a time due though a row for it was written: as two schedulers racing would. */
function stuckOn(jobId: string, scheduledFor: string, tooLate: boolean): Pick<ScheduleService, "due" | "nextDueAfter"> {
  return {
    due: () => [{ jobId, jobName: "Photos", poolId: "pool-d1", scheduledFor: new Date(scheduledFor), tooLate }],
    nextDueAfter: () => null,
  };
}

describe("the unique index backstop", () => {
  it("ignores and logs a time already recorded, for a late run and a missed one", async () => {
    const jobId = scheduledJob("Photos");
    const handled = harness.insertRun(jobId, { status: "skipped", trigger: "schedule", scheduledFor: "2026-03-10T02:00:00.000Z" });

    for (const tooLate of [false, true]) {
      const scheduler = await start({ schedules: stuckOn(jobId, "2026-03-10T02:00:00.000Z", tooLate) });
      await scheduler.tick();
      await scheduler.stop();
    }

    expect(rows(jobId).map((row) => row.id)).toEqual([handled]);
    expect(errors).toEqual([]);
    expect(warnings).toHaveLength(4);
    expect(warnings[0]).toEqual({ jobId, scheduledFor: "2026-03-10T02:00:00.000Z" });
    expect(harness.disks.heldRuns()).toEqual([]);
  });
});
