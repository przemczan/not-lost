import { jobDetailSchema, upcomingRunsRoute, type Schedule } from "@notlost/contracts";
import { eq, insertDisk, insertSyncJob, syncRuns } from "@notlost/core";
import { FakeUsbPort, FakeZfsPort } from "@notlost/host/fakes";
import { afterEach, describe, expect, it } from "vitest";
import { fakeClock, startTestServer, type TestServer } from "../../../test-support.ts";
import { createFakeHelperClient } from "../../disks/testing.ts";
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
    helper: createFakeHelperClient({ usb: new FakeUsbPort(), zfs: new FakeZfsPort() }),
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

function seedDisk(id: string): void {
  insertDisk(
    current().app.database.db,
    {
      id,
      label: `Disk ${id}`,
      usbVendor: "0781",
      usbProduct: "5583",
      usbSerial: `S-${id}`,
      usbPort: `2-${id}`,
      usbModel: null,
      sizeBytes: null,
      poolName: `pool-${id}`,
      poolGuid: `guid-${id}`,
    },
    NOW,
  );
}

function seedJob(id: string, seed: { name: string; diskId?: string; schedule: Schedule | null; enabled?: boolean }): void {
  insertSyncJob(current().app.database.db, {
    share: { id: `share-${id}`, address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: NOW, updatedAt: NOW },
    job: {
      id,
      name: seed.name,
      shareId: `share-${id}`,
      sourceSubpath: "",
      diskId: seed.diskId ?? "d1",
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

const get = (url: string) => current().request({ method: "GET", url });
const post = (url: string, payload: object) => current().request({ method: "POST", url, payload });
const patch = (url: string, payload: object) => current().request({ method: "PATCH", url, payload });

const jobBody = {
  name: "Photos",
  address: "//nas/photos",
  username: "me",
  password: "secret",
  sourceSubpath: "",
  diskId: "d1",
  destinationPath: "backups/photos",
  mirror: true,
  excludes: [],
  enabled: true,
};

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
    seedJob("j2", { name: "Archive", diskId: "d2", schedule: { kind: "daily", time: "14:00" } });
    seedJob("j3", { name: "Music", schedule: { kind: "weekly", weekdays: [3], time: "01:00" } });
    seedJob("j4", { name: "Off", schedule: { kind: "daily", time: "13:00" }, enabled: false });
    seedJob("j5", { name: "None", schedule: null });

    const response = await get("/api/schedules/upcoming");
    expect(response.statusCode).toBe(200);
    expect(upcomingRunsRoute.response.parse(response.json())).toEqual({
      timeZone: WARSAW,
      runs: [
        { jobId: "j2", jobName: "Archive", diskId: "d2", at: "2026-03-10T13:00:00.000Z" },
        { jobId: "j1", jobName: "Photos", diskId: "d1", at: "2026-03-10T13:00:00.000Z" },
        { jobId: "j3", jobName: "Music", diskId: "d1", at: "2026-03-11T00:00:00.000Z" },
      ],
    });

    const onD1 = upcomingRunsRoute.response.parse((await get("/api/schedules/upcoming?diskId=d1")).json());
    expect(onD1.runs.map((run) => run.jobId)).toEqual(["j1", "j3"]);
    const limited = upcomingRunsRoute.response.parse((await get("/api/schedules/upcoming?limit=1")).json());
    expect(limited.runs.map((run) => run.jobId)).toEqual(["j2"]);
    expect((await get("/api/schedules/upcoming?limit=0")).statusCode).toBe(400);
    expect((await get("/api/schedules/upcoming?limit=101")).statusCode).toBe(400);
    expect(upcomingRunsRoute.response.parse((await get("/api/schedules/upcoming?diskId=d9")).json()).runs).toEqual([]);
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
