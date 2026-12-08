import { jobDetailSchema, scheduleTimelineRoute, upcomingRunsRoute, type Schedule } from "@notlost/contracts";
import { eq, insertSyncJob, insertSyncRun, syncRuns, type NewSyncRun } from "@notlost/core";
import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { afterEach, describe, expect, it } from "vitest";
import { fakeClock, startTestServer, type TestServer } from "../../../test-support.ts";
import { createFakeHelperClient } from "../../disks/testing.ts";
import { seedDisk as seedStoredDisk, seedMirrorPool, type SeedPool } from "../test-seed.ts";
import { ManualTimers } from "./test-kit.ts";

const NOW = "2026-03-10T12:00:00.000Z";
const WARSAW = "Europe/Warsaw";

let server: TestServer | undefined;
let timers: ManualTimers;

afterEach(async () => {
  await server?.app.close();
  server = undefined;
});

/** A server in Warsaw at NOW (a Tuesday, CET), with a fake helper that seals passwords, and timers the test holds. */
async function start(options: { signedIn?: boolean } = {}): Promise<TestServer> {
  timers = new ManualTimers();
  server = await startTestServer({
    clock: fakeClock(NOW).clock,
    timeZone: WARSAW,
    timers,
    helper: createFakeHelperClient({ usb: new FakeUsbPort(), zfsHost: new FakeZfsHost() }),
  });
  if (options.signedIn !== false) await server.signIn();
  await server.app.services.sync.ready;
  seedDisk("d1");
  seedDisk("d2");
  return server;
}

function current(): TestServer {
  if (server === undefined) throw new Error("No server.");
  return server;
}

/** A Disk with one Pool, `pool-<id>` named `<id>`, or with the Pools given. */
function seedDisk(id: string, pools?: readonly SeedPool[]): void {
  seedStoredDisk(current().app.database.db, { id, ...(pools === undefined ? {} : { pools }) });
}

function seedJob(id: string, seed: { name: string; poolId?: string; schedule: Schedule | null; enabled?: boolean }): void {
  insertSyncJob(current().app.database.db, {
    share: { id: `share-${id}`, address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: NOW, updatedAt: NOW },
    job: {
      id,
      name: seed.name,
      shareId: `share-${id}`,
      sourceSubpath: "",
      poolId: seed.poolId ?? "pool-d1",
      destinationPath: `backups/${id}`,
      excludes: [],
      enabled: seed.enabled ?? true,
      schedule: seed.schedule,
      scheduleSetAt: "2026-03-01T00:00:00.000Z",
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
}

function seedRun(id: string, seed: Partial<NewSyncRun>): void {
  insertSyncRun(current().app.database.db, {
    id,
    jobId: "j1",
    jobName: "Photos",
    poolId: "pool-d1",
    poolName: "d1",
    diskLabel: "Disk d1",
    trigger: "schedule",
    status: "succeeded",
    queuedAt: seed.startedAt ?? seed.endedAt ?? NOW,
    ...seed,
  });
}

const get = (url: string) => current().request({ method: "GET", url });

const post = (url: string, payload: object) => current().request({ method: "POST", url, payload });
const patch = (url: string, payload: object) => current().request({ method: "PATCH", url, payload });

const jobBody = {
  name: "Photos",
  address: "//nas/photos",
  username: "me",
  password: "secret",
  sourceSubpath: "",
  poolId: "pool-d1",
  destinationPath: "backups/photos",
  mirror: true,
  excludes: [],
  enabled: true,
};

async function timeline(query: string) {
  const response = await get(`/api/schedules/timeline?${query}`);
  expect(response.statusCode).toBe(200);
  return scheduleTimelineRoute.response.parse(response.json());
}

describe("job schedules over HTTP", () => {
  it("create a job with a schedule, stored with its weekdays sorted and its next run filled", async () => {
    await start();
    const created = await post("/api/jobs", { ...jobBody, schedule: { kind: "weekly", weekdays: [5, 1], time: "02:00" } });

    expect(created.statusCode).toBe(201);
    const detail = jobDetailSchema.parse(created.json());
    // Friday 02:00 CET.
    expect(detail).toMatchObject({ schedule: { kind: "weekly", weekdays: [1, 5], time: "02:00" }, nextRunAt: "2026-03-13T01:00:00.000Z" });
    expect(jobDetailSchema.parse((await get(`/api/jobs/${detail.id}`)).json()).schedule).toEqual({
      kind: "weekly",
      weekdays: [1, 5],
      time: "02:00",
    });

    const none = jobDetailSchema.parse((await post("/api/jobs", { ...jobBody, name: "Music", destinationPath: "music" })).json());
    expect(none).toMatchObject({ schedule: null, nextRunAt: null });
  });

  it("update a job's schedule, clear it, and have no next run while disabled", async () => {
    await start();
    seedJob("j1", { name: "Photos", schedule: null });

    const monthly = jobDetailSchema.parse((await patch("/api/jobs/j1", { schedule: { kind: "monthly", day: 28, time: "23:30" } })).json());
    expect(monthly).toMatchObject({ schedule: { kind: "monthly", day: 28, time: "23:30" }, nextRunAt: "2026-03-28T22:30:00.000Z" });
    const disabled = jobDetailSchema.parse((await patch("/api/jobs/j1", { enabled: false })).json());
    expect(disabled).toMatchObject({ schedule: { kind: "monthly", day: 28 }, nextRunAt: null });
    await patch("/api/jobs/j1", { enabled: true });
    const cleared = jobDetailSchema.parse((await patch("/api/jobs/j1", { schedule: null })).json());
    expect(cleared).toMatchObject({ schedule: null, nextRunAt: null });
  });

  it("answer an invalid schedule with 400 and the schedule's field", async () => {
    await start();
    seedJob("j1", { name: "Photos", schedule: null });
    const cases: [object, string][] = [
      [{ kind: "daily", time: "24:00" }, "schedule.time"],
      [{ kind: "daily", time: "2:00" }, "schedule.time"],
      [{ kind: "weekly", weekdays: [], time: "02:00" }, "schedule.weekdays"],
      [{ kind: "weekly", weekdays: [8], time: "02:00" }, "schedule.weekdays"],
      [{ kind: "weekly", weekdays: [1, 1], time: "02:00" }, "schedule.weekdays"],
      [{ kind: "monthly", day: 0, time: "02:00" }, "schedule.day"],
      [{ kind: "monthly", day: 29, time: "02:00" }, "schedule.day"],
    ];

    for (const [schedule, field] of cases) {
      for (const response of [
        await post("/api/jobs", { ...jobBody, name: "New", destinationPath: "new", schedule }),
        await patch("/api/jobs/j1", { schedule }),
      ]) {
        expect(response.statusCode, JSON.stringify(schedule)).toBe(400);
        expect(response.json(), JSON.stringify(schedule)).toMatchObject({
          code: "invalid-request",
          fields: { [field]: expect.any(String) },
        });
      }
    }
  });
});

describe("GET /api/schedules/upcoming", () => {
  it("needs a session", async () => {
    await start({ signedIn: false });
    expect((await get("/api/schedules/upcoming")).statusCode).toBe(401);
  });

  it("lists each enabled job's next run soonest first, then by name, with the time zone", async () => {
    await start();
    seedJob("j1", { name: "Photos", schedule: { kind: "daily", time: "14:00" } });
    seedJob("j2", { name: "Archive", poolId: "pool-d2", schedule: { kind: "daily", time: "14:00" } });
    seedJob("j3", { name: "Music", schedule: { kind: "weekly", weekdays: [3], time: "01:00" } });
    seedJob("j4", { name: "Off", schedule: { kind: "daily", time: "13:00" }, enabled: false });
    seedJob("j5", { name: "None", schedule: null });

    const response = await get("/api/schedules/upcoming");
    expect(response.statusCode).toBe(200);
    expect(upcomingRunsRoute.response.parse(response.json())).toEqual({
      timeZone: WARSAW,
      runs: [
        { jobId: "j2", jobName: "Archive", poolId: "pool-d2", diskIds: ["d2"], at: "2026-03-10T13:00:00.000Z" },
        { jobId: "j1", jobName: "Photos", poolId: "pool-d1", diskIds: ["d1"], at: "2026-03-10T13:00:00.000Z" },
        { jobId: "j3", jobName: "Music", poolId: "pool-d1", diskIds: ["d1"], at: "2026-03-11T00:00:00.000Z" },
      ],
    });

    const onD1 = upcomingRunsRoute.response.parse((await get("/api/schedules/upcoming?diskId=d1")).json());
    expect(onD1.runs.map((run) => run.jobId)).toEqual(["j1", "j3"]);
    const ofPool = upcomingRunsRoute.response.parse((await get("/api/schedules/upcoming?poolId=pool-d2")).json());
    expect(ofPool.runs.map((run) => run.jobId)).toEqual(["j2"]);
    const limited = upcomingRunsRoute.response.parse((await get("/api/schedules/upcoming?limit=1")).json());
    expect(limited.runs.map((run) => run.jobId)).toEqual(["j2"]);
    expect((await get("/api/schedules/upcoming?limit=0")).statusCode).toBe(400);
    expect((await get("/api/schedules/upcoming?limit=101")).statusCode).toBe(400);
    expect(upcomingRunsRoute.response.parse((await get("/api/schedules/upcoming?diskId=d9")).json()).runs).toEqual([]);
  });

  it("lists the next runs of every Pool on a Disk with diskId, a Mirror Pool's under both Disks (sync 0008)", async () => {
    await start();
    seedDisk("d3", [
      { id: "pa", name: "alpha" },
      { id: "pb", name: "beta" },
    ]);
    seedMirrorPool(current().app.database.db, { id: "pm", name: "mirror" }, ["d2", "d3"]);
    seedJob("ja", { name: "A", poolId: "pa", schedule: { kind: "daily", time: "14:00" } });
    seedJob("jb", { name: "B", poolId: "pb", schedule: { kind: "daily", time: "15:00" } });
    seedJob("jm", { name: "M", poolId: "pm", schedule: { kind: "daily", time: "16:00" } });
    seedJob("j1", { name: "Photos", schedule: { kind: "daily", time: "17:00" } });

    const upcoming = async (query: string): Promise<string[]> =>
      upcomingRunsRoute.response.parse((await get(`/api/schedules/upcoming?${query}`)).json()).runs.map((run) => run.jobId);
    expect(await upcoming("diskId=d3")).toEqual(["ja", "jb", "jm"]);
    expect(await upcoming("diskId=d2")).toEqual(["jm"]);
    expect(await upcoming("poolId=pm&diskId=d3")).toEqual(["jm"]);
    const mirror = upcomingRunsRoute.response.parse((await get("/api/schedules/upcoming?poolId=pm")).json());
    expect(mirror.runs).toEqual([{ jobId: "jm", jobName: "M", poolId: "pm", diskIds: ["d2", "d3"], at: "2026-03-10T15:00:00.000Z" }]);
  });
});

describe("GET /api/schedules/timeline", () => {
  // Monday 9 March 01:00 CET to Monday 16 March 01:00 CET; NOW is inside it.
  const WEEK = "from=2026-03-09T00:00:00.000Z&to=2026-03-16T00:00:00.000Z";

  it("needs a session", async () => {
    await start({ signedIn: false });
    expect((await get(`/api/schedules/timeline?${WEEK}`)).statusCode).toBe(401);
  });

  it("answers a window that is empty, reversed, longer than 8 days or not ISO with 400, as the upcoming route does", async () => {
    await start();
    const cases: [string, string][] = [
      ["from=2026-03-09T00:00:00.000Z&to=2026-03-09T00:00:00.000Z", "querystring/to The window must end after it starts."],
      ["from=2026-03-16T00:00:00.000Z&to=2026-03-09T00:00:00.000Z", "querystring/to The window must end after it starts."],
      ["from=2026-03-09T00:00:00.000Z&to=2026-03-17T00:00:00.001Z", "querystring/to The window can be at most 8 days long."],
      ["from=2026-03-09&to=2026-03-16T00:00:00.000Z", "querystring/from Enter the window's start as an ISO date and time."],
      ["to=2026-03-16T00:00:00.000Z", "querystring/from Enter the window's start as an ISO date and time."],
    ];
    for (const [query, message] of cases) {
      const response = await get(`/api/schedules/timeline?${query}`);
      expect(response.statusCode, query).toBe(400);
      expect(response.json(), query).toMatchObject({ code: "FST_ERR_VALIDATION", message });
    }
    expect((await get("/api/schedules/timeline?from=2026-03-09T00:00:00.000Z&to=2026-03-17T00:00:00.000Z")).statusCode).toBe(200);
  });

  it("lists every occurrence of daily, weekly and monthly schedules in the window, soonest first, with the time zone", async () => {
    await start();
    seedJob("j1", { name: "Photos", schedule: { kind: "daily", time: "14:00" } });
    seedJob("j2", { name: "Archive", poolId: "pool-d2", schedule: { kind: "monthly", day: 15, time: "00:30" } });
    // Monday 01:00 CET is the window's start, which counts; the next Monday is its end, which doesn't.
    seedJob("j3", { name: "Music", schedule: { kind: "weekly", weekdays: [1, 3], time: "01:00" } });
    seedJob("j4", { name: "Off", schedule: { kind: "daily", time: "13:00" }, enabled: false });
    seedJob("j5", { name: "None", schedule: null });

    const week = await timeline(WEEK);
    expect(week).toMatchObject({ timeZone: WARSAW, from: "2026-03-09T00:00:00.000Z", to: "2026-03-16T00:00:00.000Z", runs: [] });
    expect(week.scheduled.map((run) => `${run.jobId} ${run.at}`)).toEqual([
      "j3 2026-03-09T00:00:00.000Z",
      "j1 2026-03-09T13:00:00.000Z",
      "j1 2026-03-10T13:00:00.000Z",
      "j3 2026-03-11T00:00:00.000Z",
      "j1 2026-03-11T13:00:00.000Z",
      "j1 2026-03-12T13:00:00.000Z",
      "j1 2026-03-13T13:00:00.000Z",
      "j1 2026-03-14T13:00:00.000Z",
      "j2 2026-03-14T23:30:00.000Z",
      "j1 2026-03-15T13:00:00.000Z",
    ]);
    expect(week.scheduled[0]).toEqual({
      jobId: "j3",
      jobName: "Music",
      poolId: "pool-d1",
      diskIds: ["d1"],
      at: "2026-03-09T00:00:00.000Z",
      expectedDurationMs: null,
    });

    const onD2 = await timeline(`${WEEK}&diskId=d2`);
    expect(onD2.scheduled).toEqual([
      { jobId: "j2", jobName: "Archive", poolId: "pool-d2", diskIds: ["d2"], at: "2026-03-14T23:30:00.000Z", expectedDurationMs: null },
    ]);
    expect((await timeline(`${WEEK}&diskId=d9`)).scheduled).toEqual([]);
    expect((await timeline(`${WEEK}&poolId=pool-d2`)).scheduled.map((run) => run.jobId)).toEqual(["j2"]);
  });

  it("lists the occurrences and runs of every Pool on a Disk with diskId (sync 0008)", async () => {
    await start();
    seedDisk("d3", [
      { id: "pa", name: "alpha" },
      { id: "pb", name: "beta" },
    ]);
    seedMirrorPool(current().app.database.db, { id: "pm", name: "mirror" }, ["d2", "d3"]);
    seedJob("ja", { name: "A", poolId: "pa", schedule: { kind: "daily", time: "14:00" } });
    seedJob("jb", { name: "B", poolId: "pb", schedule: { kind: "daily", time: "15:00" } });
    seedJob("jm", { name: "M", poolId: "pm", schedule: { kind: "daily", time: "16:00" } });
    seedJob("j1", { name: "Photos", schedule: { kind: "daily", time: "17:00" } });
    const run = { startedAt: "2026-03-09T13:00:00.000Z", endedAt: "2026-03-09T13:30:00.000Z" };
    seedRun("ra", { ...run, jobId: "ja", poolId: "pa", poolName: "alpha" });
    seedRun("rm", { ...run, jobId: "jm", poolId: "pm", poolName: "mirror" });
    seedRun("r1", { ...run, jobId: "j1" });
    const DAY = "from=2026-03-09T00:00:00.000Z&to=2026-03-10T00:00:00.000Z";

    const onD3 = await timeline(`${DAY}&diskId=d3`);
    expect(onD3.scheduled.map((occurrence) => occurrence.jobId)).toEqual(["ja", "jb", "jm"]);
    expect(onD3.runs.map((entry) => entry.id).toSorted()).toEqual(["ra", "rm"]);
    const onD2 = await timeline(`${DAY}&diskId=d2`);
    expect(onD2.scheduled).toMatchObject([{ jobId: "jm", poolId: "pm", diskIds: ["d2", "d3"] }]);
    expect(onD2.runs).toMatchObject([{ id: "rm", poolId: "pm", diskIds: ["d2", "d3"] }]);
    expect((await timeline(`${DAY}&poolId=pa`)).runs.map((entry) => entry.id)).toEqual(["ra"]);
  });

  it("follows the host's DST changes: a skipped time runs shifted, a repeated one runs once", async () => {
    await start();
    seedJob("j1", { name: "Photos", schedule: { kind: "daily", time: "02:30" } });

    // Warsaw springs forward on Sunday 29 March 2026, 02:00 CET to 03:00 CEST: 02:30 runs at 03:30 CEST.
    const spring = await timeline("from=2026-03-27T00:00:00.000Z&to=2026-03-31T00:00:00.000Z");
    expect(spring.scheduled.map((run) => run.at)).toEqual([
      "2026-03-27T01:30:00.000Z",
      "2026-03-28T01:30:00.000Z",
      "2026-03-29T01:30:00.000Z",
      "2026-03-30T00:30:00.000Z",
    ]);
    // It falls back on Sunday 25 October 2026, 03:00 CEST to 02:00 CET: 02:30 runs at its first, CEST occurrence.
    const autumn = await timeline("from=2026-10-24T00:00:00.000Z&to=2026-10-27T00:00:00.000Z");
    expect(autumn.scheduled.map((run) => run.at)).toEqual([
      "2026-10-24T00:30:00.000Z",
      "2026-10-25T00:30:00.000Z",
      "2026-10-26T01:30:00.000Z",
    ]);
  });

  it("expects each occurrence to take as long as the job's last finished run", async () => {
    await start();
    seedJob("j1", { name: "Photos", schedule: { kind: "daily", time: "14:00" } });
    seedJob("j2", { name: "Music", schedule: { kind: "daily", time: "15:00" } });
    seedRun("r1", { startedAt: "2026-03-01T13:00:00.000Z", endedAt: "2026-03-01T13:10:00.000Z" });
    seedRun("r2", { status: "failed", startedAt: "2026-03-02T13:00:00.000Z", endedAt: "2026-03-02T14:00:00.000Z" });
    // Cut short, a dry run and a skipped run say nothing about how long the job takes.
    seedRun("r3", { status: "cancelled", startedAt: "2026-03-03T13:00:00.000Z", endedAt: "2026-03-03T13:01:00.000Z" });
    seedRun("r4", { dryRun: true, startedAt: "2026-03-04T13:00:00.000Z", endedAt: "2026-03-04T13:00:05.000Z" });
    seedRun("r5", { status: "skipped", errorCode: "missed", endedAt: "2026-03-05T13:00:00.000Z" });

    const scheduled = (await timeline("from=2026-03-11T00:00:00.000Z&to=2026-03-12T00:00:00.000Z")).scheduled;
    expect(scheduled.map((run) => [run.jobId, run.expectedDurationMs])).toEqual([
      ["j1", 3_600_000],
      ["j2", null],
    ]);
  });

  it("lists the runs that overlap the window, oldest first, without queued ones", async () => {
    await start();
    seedJob("j1", { name: "Photos", schedule: null });
    seedRun("before", { startedAt: "2026-03-08T20:00:00.000Z", endedAt: "2026-03-08T23:59:59.999Z" });
    seedRun("spanning", { startedAt: "2026-03-08T23:30:00.000Z", endedAt: "2026-03-09T00:30:00.000Z" });
    seedRun("skipped", {
      status: "skipped",
      errorCode: "missed",
      scheduledFor: "2026-03-09T13:00:00.000Z",
      endedAt: "2026-03-09T13:00:00.000Z",
    });
    seedRun("warned", {
      startedAt: "2026-03-09T14:00:00.000Z",
      endedAt: "2026-03-09T15:00:00.000Z",
      warningCode: "partial",
      warningMessage: "Some files were skipped.",
    });
    seedRun("other-disk", {
      poolId: "pool-d2",
      poolName: "d2",
      diskLabel: "Disk d2",
      startedAt: "2026-03-09T16:00:00.000Z",
      endedAt: "2026-03-09T17:00:00.000Z",
    });
    seedRun("running", { status: "running", startedAt: "2026-03-10T11:00:00.000Z" });
    seedRun("queued", { status: "queued", queuedAt: "2026-03-10T11:30:00.000Z" });
    seedRun("after", { startedAt: "2026-03-16T00:00:00.000Z", endedAt: "2026-03-16T01:00:00.000Z" });

    const runs = (await timeline(WEEK)).runs;
    expect(runs.map((run) => run.id)).toEqual(["spanning", "skipped", "warned", "other-disk", "running"]);
    expect(runs.find((run) => run.id === "warned")).toEqual({
      id: "warned",
      jobId: "j1",
      jobName: "Photos",
      poolId: "pool-d1",
      diskIds: ["d1"],
      status: "succeeded",
      startedAt: "2026-03-09T14:00:00.000Z",
      endedAt: "2026-03-09T15:00:00.000Z",
      warning: { code: "partial", message: "Some files were skipped." },
    });
    expect(runs.find((run) => run.id === "skipped")).toMatchObject({ status: "skipped", startedAt: null, warning: null });
    expect(runs.find((run) => run.id === "running")).toMatchObject({ status: "running", endedAt: null });

    expect((await timeline(`${WEEK}&diskId=d1`)).runs.map((run) => run.id)).toEqual(["spanning", "skipped", "warned", "running"]);
    // A window after NOW: the running run hasn't reached it yet.
    expect((await timeline("from=2026-03-11T00:00:00.000Z&to=2026-03-12T00:00:00.000Z")).runs).toEqual([]);
  });
});

describe("the server's scheduler", () => {
  it("handles due times and stops when the app closes", async () => {
    const app = (await start()).app;
    // 00:30 CET on 2026-03-10 is 12.5 hours before NOW: recorded as missed.
    seedJob("j1", { name: "Photos", schedule: { kind: "daily", time: "00:30" } });
    const armed = timers.nextArm();
    app.services.scheduler.poke();
    await armed;

    const rows = app.database.db.select().from(syncRuns).where(eq(syncRuns.jobId, "j1")).all();
    expect(rows).toEqual([expect.objectContaining({ status: "skipped", errorCode: "missed", scheduledFor: "2026-03-09T23:30:00.000Z" })]);
    expect(timers.delays).toHaveLength(1);

    await app.close();
    server = undefined;
    expect(timers.delays).toEqual([]);
  });
});
