import {
  diskQueueSchema,
  jobDetailSchema,
  listJobsRoute,
  runDetailSchema,
  runEventSchema,
  runLogPageSchema,
  runPageSchema,
  runsEventSchema,
  type RunDetail,
} from "@notlost/contracts";
import { appendRunBatch, insertSyncJob, insertSyncRun, type NewSyncRun } from "@notlost/core";
import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import Fastify from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { afterEach, describe, expect, it } from "vitest";
import type { HelperClient } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { createFakeHelperClient, type FakeHelperClient } from "../disks/testing.ts";
import { registerSyncRoutes } from "./routes.ts";
import { seedDisk as seedStoredDisk, seedMirrorPool, type SeedPool } from "./test-seed.ts";
import type { RunActivity, RunService, SyncService } from "./types.ts";

let server: TestServer;
const releases: (() => void)[] = [];

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await server.app.close();
});

const NOW = "2026-01-01T00:00:00.000Z";

async function start(options: { signedIn?: boolean; helper?: HelperClient; heartbeatMs?: number } = {}): Promise<void> {
  server = await startTestServer({
    ...(options.helper === undefined ? {} : { helper: options.helper }),
    ...(options.heartbeatMs === undefined ? {} : { runEventsHeartbeatMs: options.heartbeatMs }),
  });
  if (options.signedIn !== false) await server.signIn();
  // Rows inserted after this stay as written: recovery has already run.
  await server.app.services.sync.ready;
}

/** A fake helper on empty fake ports; it also seals passwords. */
function fakeHelper(): FakeHelperClient {
  return createFakeHelperClient({ usb: new FakeUsbPort(), zfsHost: new FakeZfsHost() });
}

/** A Disk with one Pool, `pool-<id>` named `<id>`, or with the Pools given. */
function seedDisk(id = "d1", pools?: readonly SeedPool[]): void {
  seedStoredDisk(server.app.database.db, { id, ...(pools === undefined ? {} : { pools }) });
}

function seedJob(id: string, seed: { name?: string; poolId?: string; destinationPath?: string } = {}): void {
  insertSyncJob(server.app.database.db, {
    share: { id: `share-${id}`, address: "//nas/photos", username: "me", encryptedPassword: "blob", createdAt: NOW, updatedAt: NOW },
    job: {
      id,
      name: seed.name ?? `Job ${id}`,
      shareId: `share-${id}`,
      sourceSubpath: "",
      poolId: seed.poolId ?? "pool-d1",
      destinationPath: seed.destinationPath ?? `backups/${id}`,
      mirror: false,
      excludes: [],
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
}

function seedRun(id: string, run: Partial<NewSyncRun> = {}): void {
  insertSyncRun(server.app.database.db, {
    id,
    jobId: null,
    jobName: "Photos",
    poolId: "pool-d1",
    poolName: "d1",
    diskLabel: "Disk d1",
    trigger: "manual",
    status: "succeeded",
    step: null,
    queuedAt: NOW,
    ...(run.status === "queued" ? {} : { startedAt: NOW, endedAt: NOW }),
    ...run,
  });
}

function seedLines(runId: string, count: number, errorAt?: number): void {
  appendRunBatch(server.app.database.db, {
    runId,
    lines: Array.from({ length: count }, (_, index) => ({
      seq: index + 1,
      at: NOW,
      kind: index + 1 === errorAt ? ("error" as const) : ("copied" as const),
      text: `line ${index + 1}`,
    })),
    limits: { maxLines: 20_000, headLines: 1000 },
  });
}

const get = (url: string, headers: Record<string, string> = {}) => server.request({ method: "GET", url, headers });
const post = (url: string, payload: object = {}) => server.request({ method: "POST", url, payload });
const patch = (url: string, payload: object) => server.request({ method: "PATCH", url, payload });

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

interface Frame {
  readonly event: string;
  readonly id: string | undefined;
  readonly data: unknown;
}

function frames(body: string): Frame[] {
  return body
    .split("\n\n")
    .map((block) => block.split("\n"))
    .filter((lines) => lines.some((line) => line.startsWith("event:")))
    .map((lines) => {
      const field = (name: string): string | undefined => lines.find((line) => line.startsWith(`${name}: `))?.slice(name.length + 2);
      return { event: field("event") ?? "", id: field("id"), data: JSON.parse(field("data") ?? "null") as unknown };
    });
}

const pause = (milliseconds: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, milliseconds));

const unseen = async (): Promise<number> => (await get("/api/notices/summary")).json<{ unseen: number }>().unseen;
const notices = async () => runPageSchema.parse((await get("/api/runs?filter=notices")).json());

/** A failed run with lines 1 to 5. */
async function startWithEndedRun(): Promise<void> {
  await start();
  seedDisk();
  seedRun("r1", { status: "failed", errorCode: "failed", errorMessage: "No." });
  seedLines("r1", 5);
}

function expectReplayFrom3(body: string): void {
  const sent = frames(body);
  expect(sent.map((frame) => `${frame.event} ${frame.id}`)).toEqual(["run.log 3", "run.log 4", "run.log 5", "run.state 5", "run.end 5"]);
  for (const frame of sent) runEventSchema.parse(frame.data);
  expect(sent[0]?.data).toMatchObject({ type: "run.log", line: { seq: 3, text: "line 3" } });
  expect(sent[4]?.data).toEqual({ type: "run.end", runId: "r1", status: "failed" });
}

describe("the sync routes", () => {
  it("need a session and a same-origin request", async () => {
    await start({ signedIn: false });

    expect((await get("/api/jobs")).statusCode).toBe(401);
    expect((await get("/api/runs")).statusCode).toBe(401);
    expect((await get("/api/runs/events")).statusCode).toBe(401);
    expect((await get("/api/runs/r1/events")).statusCode).toBe(401);
    await server.signIn();
    const crossSite = await server.request({
      method: "POST",
      url: "/api/runs/r1/cancel",
      payload: {},
      headers: { origin: "http://evil.test" },
    });
    expect(crossSite.statusCode).toBe(403);
  });

  it("list and show jobs, filtered by disk, with 404 for an unknown one", async () => {
    await start();
    seedDisk("d1");
    seedDisk("d2");
    seedJob("j1");
    seedJob("j2", { poolId: "pool-d2" });

    const all = listJobsRoute.response.parse((await get("/api/jobs")).json());
    expect(all.jobs.map((job) => job.id).toSorted()).toEqual(["j1", "j2"]);
    const onD2 = listJobsRoute.response.parse((await get("/api/jobs?diskId=d2")).json());
    expect(onD2.jobs.map((job) => job.id)).toEqual(["j2"]);
    const ofPool = listJobsRoute.response.parse((await get("/api/jobs?poolId=pool-d1")).json());
    expect(ofPool.jobs.map((job) => job.id)).toEqual(["j1"]);
    expect(jobDetailSchema.parse((await get("/api/jobs/j1")).json())).toMatchObject({ id: "j1", passwordSet: true });
    const missing = await get("/api/jobs/nope");
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toEqual({ code: "not-found", message: "Not found." });
  });

  it("answer a body that fails validation with 400 and a message per field", async () => {
    await start();
    seedDisk();

    const response = await post("/api/jobs", { ...jobBody, name: " ", address: "nas/photos" });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      code: "invalid-request",
      message: "Enter a name.",
      fields: { name: "Enter a name.", address: "Write the address as //host/share." },
    });
    const extra = await post("/api/jobs", { ...jobBody, colour: "red" });
    expect(extra.statusCode).toBe(400);
    expect(extra.json()).toMatchObject({ code: "invalid-request" });
    expect(extra.json()).not.toHaveProperty("fields");
  });

  it("answer 503 when the helper can't seal the password", async () => {
    await start();
    seedDisk();

    const response = await post("/api/jobs", jobBody);

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ code: "helper-unavailable" });
  });

  it("create a job with 201, and refuse a used name or an overlapping folder with 409 and the field", async () => {
    await start({ helper: fakeHelper() });
    seedDisk();

    const created = await post("/api/jobs", jobBody);
    expect(created.statusCode).toBe(201);
    expect(jobDetailSchema.parse(created.json())).toMatchObject({
      name: "Photos",
      passwordSet: true,
      poolId: "pool-d1",
      poolName: "d1",
      diskLabel: "Disk d1",
      diskIds: ["d1"],
    });
    const unknownPool = await post("/api/jobs", { ...jobBody, name: "Elsewhere", poolId: "nope" });
    expect(unknownPool.statusCode).toBe(400);
    expect(unknownPool.json()).toMatchObject({ code: "invalid-request", fields: { poolId: expect.any(String) } });

    const sameName = await post("/api/jobs", { ...jobBody, name: "photos", destinationPath: "other" });
    expect(sameName.statusCode).toBe(409);
    expect(sameName.json()).toMatchObject({ code: "name-in-use", fields: { name: "This name is already used." } });
    const overlapping = await post("/api/jobs", { ...jobBody, name: "Inside", destinationPath: "backups/photos/2024" });
    expect(overlapping.statusCode).toBe(409);
    expect(overlapping.json()).toMatchObject({ code: "destination-overlaps", fields: { destinationPath: expect.any(String) } });
  });

  it("update a job, with its refusals", async () => {
    await start();
    seedDisk();
    seedJob("j1", { name: "Photos", destinationPath: "photos" });
    seedJob("j2", { name: "Music", destinationPath: "music" });

    const disabled = await patch("/api/jobs/j2", { enabled: false, name: "Songs" });
    expect(disabled.statusCode).toBe(200);
    expect(jobDetailSchema.parse(disabled.json())).toMatchObject({ enabled: false, name: "Songs" });

    const sameName = await patch("/api/jobs/j2", { name: "PHOTOS" });
    expect(sameName.statusCode).toBe(409);
    expect(sameName.json()).toMatchObject({ code: "name-in-use", fields: { name: expect.any(String) } });
    const overlapping = await patch("/api/jobs/j2", { destinationPath: "photos/inner" });
    expect(overlapping.statusCode).toBe(409);
    expect(overlapping.json()).toMatchObject({ code: "destination-overlaps" });
    const noPassword = await patch("/api/jobs/j2", { username: "other" });
    expect(noPassword.statusCode).toBe(400);
    expect(noPassword.json()).toMatchObject({ code: "password-required", fields: { password: "Enter the password." } });
    expect((await patch("/api/jobs/nope", { enabled: true })).statusCode).toBe(404);
  });

  it("delete a job with 204, and refuse while it has a run queued", async () => {
    await start();
    seedDisk();
    seedJob("j1");
    seedJob("j2");
    seedRun("r1", { jobId: "j2", status: "queued", step: "queued" });

    expect((await server.request({ method: "DELETE", url: "/api/jobs/j1" })).statusCode).toBe(204);
    expect((await get("/api/jobs/j1")).statusCode).toBe(404);
    const busy = await server.request({ method: "DELETE", url: "/api/jobs/j2" });
    expect(busy.statusCode).toBe(409);
    expect(busy.json()).toMatchObject({ code: "job-busy" });
    expect((await server.request({ method: "DELETE", url: "/api/jobs/nope" })).statusCode).toBe(404);
  });

  it("start a run with 202, and refuse a second one with the active run's id", async () => {
    await start();
    seedDisk();
    seedJob("j1");
    seedJob("j2");
    seedRun("active", { jobId: "j2", status: "queued", step: "queued" });

    // Before any start: a start wakes the disk's queue, which would take up the seeded run too.
    const again = await post("/api/jobs/j2/runs", { dryRun: false, keepAwake: false });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toEqual({ code: "already-active", message: expect.any(String), runId: "active" });

    const started = await post("/api/jobs/j1/runs", { dryRun: true, keepAwake: false });
    expect(started.statusCode).toBe(202);
    const { runId } = started.json<{ runId: string }>();
    expect(runDetailSchema.parse((await get(`/api/runs/${runId}`)).json())).toMatchObject({ jobId: "j1", dryRun: true, trigger: "manual" });
    expect((await post("/api/jobs/nope/runs", { dryRun: false, keepAwake: false })).statusCode).toBe(404);
    expect((await post("/api/jobs/j1/runs", { dryRun: false })).statusCode).toBe(400);
  });

  it("cancel a run with 202, and refuse one that ended or is not in the service's hands", async () => {
    const helper = fakeHelper();
    await start({ helper });
    seedDisk();
    seedJob("j1");
    seedRun("ended", { status: "succeeded" });
    seedDisk("d2");
    // On another disk, so no queue takes it up: queued in the database, but the service doesn't run it.
    seedRun("orphan", { status: "queued", step: "queued", poolId: "pool-d2", poolName: "d2", diskLabel: "Disk d2" });
    // The run's wake waits at its first helper call, so it is still cancellable.
    releases.push(helper.hold("usb.list"));

    const { runId } = (await post("/api/jobs/j1/runs", { dryRun: false, keepAwake: false })).json<{ runId: string }>();
    expect((await post(`/api/runs/${runId}/cancel`)).statusCode).toBe(202);

    const ended = await post("/api/runs/ended/cancel");
    expect(ended.statusCode).toBe(409);
    expect(ended.json()).toMatchObject({ code: "not-cancellable" });
    expect((await post("/api/runs/orphan/cancel")).json()).toMatchObject({ code: "not-cancellable" });
    expect((await post("/api/runs/nope/cancel")).statusCode).toBe(404);
  });

  it("list runs by filter, job and page, with the counts", async () => {
    await start();
    seedDisk();
    seedDisk("d2");
    seedJob("j1");
    for (let index = 0; index < 55; index += 1) {
      seedRun(`ok-${index}`, { jobId: "j1", queuedAt: `2026-01-01T00:${String(index).padStart(2, "0")}:00.000Z` });
    }
    seedRun("failed", { status: "failed", errorCode: "failed", errorMessage: "No." });
    seedRun("dry", { dryRun: true, poolId: "pool-d2", poolName: "d2", diskLabel: "Disk d2" });
    seedRun("queued", { status: "queued", step: "queued" });

    const first = runPageSchema.parse((await get("/api/runs")).json());
    expect(first).toMatchObject({ page: 1, pageCount: 2, counts: { all: 58, active: 1, failed: 1, skipped: 0, "dry-run": 1, notices: 1 } });
    expect(first.runs).toHaveLength(50);
    const second = runPageSchema.parse((await get("/api/runs?page=2")).json());
    expect(second.runs).toHaveLength(8);
    const failed = runPageSchema.parse((await get("/api/runs?filter=failed")).json());
    expect(failed.runs.map((run) => run.id)).toEqual(["failed"]);
    const ofJob = runPageSchema.parse((await get("/api/runs?jobId=j1&filter=all")).json());
    expect(ofJob.counts.all).toBe(55);
    const onD2 = runPageSchema.parse((await get("/api/runs?diskId=d2")).json());
    expect(onD2.runs.map((run) => run.id)).toEqual(["dry"]);
    expect(onD2.runs[0]).toMatchObject({ poolId: "pool-d2", poolName: "d2", diskLabel: "Disk d2", diskIds: ["d2"] });
    const ofPool = runPageSchema.parse((await get("/api/runs?poolId=pool-d2")).json());
    expect(ofPool.runs.map((run) => run.id)).toEqual(["dry"]);
    expect((await get("/api/runs?filter=odd")).statusCode).toBe(400);
    expect((await get("/api/runs?page=0")).statusCode).toBe(400);
  });

  it("list the notices: exactly the runs the notice count counts, newest first, until each is seen", async () => {
    await start();
    seedDisk();
    seedRun("failed", { status: "failed", errorCode: "failed", errorMessage: "No.", queuedAt: "2026-01-01T00:01:00.000Z" });
    seedRun("skipped", { status: "skipped", errorCode: "missed", queuedAt: "2026-01-01T00:02:00.000Z" });
    seedRun("warned", { warningCode: "files-vanished", warningMessage: "w", queuedAt: "2026-01-01T00:03:00.000Z" });
    seedRun("clean", { queuedAt: "2026-01-01T00:04:00.000Z" });
    seedRun("seen", { status: "failed", errorCode: "failed", errorMessage: "No.", seenAt: NOW });
    seedRun("queued", { status: "queued", step: "queued" });

    const before = await notices();
    expect(before.runs.map((run) => run.id)).toEqual(["warned", "skipped", "failed"]);
    expect(before.runs.every((run) => run.notice)).toBe(true);
    expect(before.counts.notices).toBe(3);
    expect(await unseen()).toBe(3);

    expect((await post("/api/runs/skipped/seen")).statusCode).toBe(204);
    const after = await notices();
    expect(after.runs.map((run) => run.id)).toEqual(["warned", "failed"]);
    expect(after.counts.notices).toBe(2);
    expect(await unseen()).toBe(2);
  });

  it("show a run and page its log, older lines and errors only", async () => {
    await start();
    seedDisk();
    seedRun("r1");
    seedLines("r1", 5, 3);

    expect(runDetailSchema.parse((await get("/api/runs/r1")).json())).toMatchObject({ id: "r1", logSeq: 5 });
    expect((await get("/api/runs/nope")).statusCode).toBe(404);

    const newest = runLogPageSchema.parse((await get("/api/runs/r1/log?limit=2")).json());
    expect(newest.lines.map((line) => line.seq)).toEqual([4, 5]);
    expect(newest.hasOlder).toBe(true);
    const older = runLogPageSchema.parse((await get("/api/runs/r1/log?before=4&limit=2")).json());
    expect(older.lines.map((line) => line.seq)).toEqual([2, 3]);
    expect(older.hasOlder).toBe(true);
    const after = runLogPageSchema.parse((await get("/api/runs/r1/log?after=3")).json());
    expect(after.lines.map((line) => line.seq)).toEqual([4, 5]);
    const errors = runLogPageSchema.parse((await get("/api/runs/r1/log?errorsOnly=true")).json());
    expect(errors.lines).toEqual([{ seq: 3, at: NOW, kind: "error", text: "line 3" }]);
    expect(errors).toMatchObject({ hasOlder: false, logSeq: 5, logTrimmed: 0, logRemovedAt: null });
    expect((await get("/api/runs/r1/log?errorsOnly=yes")).statusCode).toBe(400);
    expect((await get("/api/runs/r1/log?limit=1001")).statusCode).toBe(400);
    expect((await get("/api/runs/nope/log")).statusCode).toBe(404);
  });

  it("mark runs seen, which lowers the notices", async () => {
    await start();
    seedDisk();
    seedRun("f1", { status: "failed", errorCode: "failed", errorMessage: "No." });
    seedRun("f2", { status: "failed", errorCode: "failed", errorMessage: "No." });
    seedRun("f3", { status: "skipped", errorCode: "missed" });
    expect(await unseen()).toBe(3);

    expect((await post("/api/runs/f1/seen")).statusCode).toBe(204);
    expect(await unseen()).toBe(2);
    expect((await post("/api/runs/nope/seen")).statusCode).toBe(404);
    expect((await post("/api/runs/seen", { runIds: ["f2"] })).statusCode).toBe(204);
    expect(await unseen()).toBe(1);
    expect((await post("/api/runs/seen", { all: true })).statusCode).toBe(204);
    expect(await unseen()).toBe(0);
    expect((await post("/api/runs/seen", { runIds: [] })).statusCode).toBe(400);
  });

  it("show a disk's queue, with 404 for an unknown disk", async () => {
    await start();
    seedDisk();
    seedRun("q1", { status: "queued", step: "queued", queuedAt: "2026-01-01T00:01:00.000Z" });
    seedRun("q2", { status: "queued", step: "queued", queuedAt: "2026-01-01T00:02:00.000Z" });

    const queue = diskQueueSchema.parse((await get("/api/disks/d1/queue")).json());
    expect(queue.running).toBeNull();
    expect(queue.queued.map((run) => run.id)).toEqual(["q1", "q2"]);
    expect((await get("/api/disks/nope/queue")).statusCode).toBe(404);
  });

  it("list the jobs and runs of every Pool on a Disk with diskId, a Mirror Pool's under both Disks (sync 0008)", async () => {
    await start();
    seedDisk("d1", [
      { id: "pa", name: "alpha" },
      { id: "pb", name: "beta" },
    ]);
    seedDisk("d2");
    seedMirrorPool(server.app.database.db, { id: "pm", name: "mirror" }, ["d1", "d2"]);
    seedJob("ja", { poolId: "pa" });
    seedJob("jb", { poolId: "pb" });
    seedJob("jm", { poolId: "pm" });
    seedJob("j2", { poolId: "pool-d2" });
    seedRun("ra", { jobId: "ja", poolId: "pa", poolName: "alpha" });
    seedRun("rm", { jobId: "jm", poolId: "pm", poolName: "mirror", diskLabel: "Disk d1, Disk d2" });
    seedRun("r2", { jobId: "j2", poolId: "pool-d2", poolName: "d2", diskLabel: "Disk d2" });

    const jobIds = async (query: string): Promise<string[]> =>
      listJobsRoute.response
        .parse((await get(`/api/jobs?${query}`)).json())
        .jobs.map((job) => job.id)
        .toSorted();
    expect(await jobIds("diskId=d1")).toEqual(["ja", "jb", "jm"]);
    expect(await jobIds("diskId=d2")).toEqual(["j2", "jm"]);
    expect(await jobIds("poolId=pm")).toEqual(["jm"]);
    const runIds = async (query: string): Promise<string[]> =>
      runPageSchema
        .parse((await get(`/api/runs?${query}`)).json())
        .runs.map((run) => run.id)
        .toSorted();
    expect(await runIds("diskId=d1")).toEqual(["ra", "rm"]);
    expect(await runIds("diskId=d2")).toEqual(["r2", "rm"]);
    expect(await runIds("poolId=pa&diskId=d1")).toEqual(["ra"]);
    expect(runDetailSchema.parse((await get("/api/runs/rm")).json())).toMatchObject({
      poolId: "pm",
      poolName: "mirror",
      diskLabel: "Disk d1, Disk d2",
      diskIds: ["d1", "d2"],
    });
  });

  it("show the queues of every Pool on a Disk together", async () => {
    await start();
    seedDisk("d1", [
      { id: "pa", name: "alpha" },
      { id: "pb", name: "beta" },
    ]);
    seedDisk("d2");
    seedRun("a1", { status: "queued", step: "queued", poolId: "pa", queuedAt: "2026-01-01T00:01:00.000Z" });
    seedRun("b1", { status: "running", step: "copying", poolId: "pb", startedAt: NOW, endedAt: null });
    seedRun("b2", { status: "queued", step: "queued", poolId: "pb", queuedAt: "2026-01-01T00:02:00.000Z" });
    seedRun("a2", { status: "queued", step: "queued", poolId: "pa", queuedAt: "2026-01-01T00:03:00.000Z" });
    seedRun("other", { status: "queued", step: "queued", poolId: "pool-d2", queuedAt: "2026-01-01T00:00:00.000Z" });

    const queue = diskQueueSchema.parse((await get("/api/disks/d1/queue")).json());
    expect(queue.running?.id).toBe("b1");
    expect(queue.queued.map((run) => run.id)).toEqual(["a1", "b2", "a2"]);
    const other = diskQueueSchema.parse((await get("/api/disks/d2/queue")).json());
    expect(other.queued.map((run) => run.id)).toEqual(["other"]);
  });
});

describe("GET /api/runs/:runId/events", () => {
  it("replays the lines after Last-Event-ID with their ids, then the state and the end, and closes", async () => {
    await startWithEndedRun();

    const response = await get("/api/runs/r1/events?after=4", { "last-event-id": "2" });

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("text/event-stream");
    expect(response.headers["x-accel-buffering"]).toBe("no");
    expectReplayFrom3(response.payload);
  });

  it("resumes from ?after= without Last-Event-ID", async () => {
    await startWithEndedRun();

    expectReplayFrom3((await get("/api/runs/r1/events?after=2")).payload);
    expect(frames((await get("/api/runs/r1/events")).payload).filter((frame) => frame.event === "run.log")).toHaveLength(5);
  });

  it("answers 404 for an unknown run", async () => {
    await start();

    const response = await get("/api/runs/nope/events");

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: "not-found" });
  });

  it("sends what arrived during the replay once, then goes live until the run ends", async () => {
    await start();
    seedDisk();
    seedRun("r1", { status: "running", step: "copying", startedAt: NOW, endedAt: null });
    seedLines("r1", 3);
    const real = server.app.services.sync;
    let listener: ((activity: RunActivity) => void) | undefined;
    const line = (seq: number) => ({ seq, at: NOW, kind: "copied" as const, text: `line ${seq}` });
    const progress = { bytes: 10, percent: 50, bytesPerSecond: 5, files: 4, deleted: 0, currentFile: "a" };
    const runs = new Proxy(real.runs, {
      get(target, key) {
        if (key === "onRunActivity") {
          return (_runId: string, next: (activity: RunActivity) => void) => {
            listener = next;
            return () => {
              listener = undefined;
            };
          };
        }
        if (key === "log") {
          return (...args: Parameters<RunService["log"]>) => {
            const page = target.log(...args);
            // Committed while the replay reads: line 3 is stored already, line 4 is not.
            listener?.({ type: "log", line: line(3) });
            listener?.({ type: "log", line: line(4) });
            listener?.({ type: "progress", progress, logSeq: 4 });
            return page;
          };
        }
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const sync: SyncService = { ready: real.ready, jobs: real.jobs, runs, close: () => real.close() };
    const app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    registerSyncRoutes(app, sync, { diskExists: () => true });
    try {
      const streaming = app.inject({ method: "GET", url: "/api/runs/r1/events" });
      await expect.poll(() => listener).toBeDefined();
      listener?.({ type: "log", line: line(5) });
      const base = runs.get("r1");
      if (base === null) throw new Error("The run is missing.");
      const end: RunDetail = { ...base, status: "cancelled", step: null, logSeq: 5 };
      listener?.({ type: "end", run: end });

      const sent = frames((await streaming).payload);

      expect(sent.map((frame) => `${frame.event} ${frame.id}`)).toEqual([
        "run.log 1",
        "run.log 2",
        "run.log 3",
        "run.state 3",
        "run.log 4",
        "run.progress 4",
        "run.log 5",
        "run.state 5",
        "run.end 5",
      ]);
      for (const frame of sent) runEventSchema.parse(frame.data);
      expect(sent[5]?.data).toEqual({ type: "run.progress", runId: "r1", progress });
      expect(listener).toBeUndefined();
    } finally {
      await app.close();
    }
  });

  it("sends heartbeat comments", async () => {
    await start({ heartbeatMs: 15 });
    seedDisk();
    seedRun("r1", { status: "queued", step: "queued" });
    const streaming = get("/api/runs/r1/events");
    await pause(60);

    await server.app.close();
    const response = await streaming;

    expect(response.payload).toContain(": heartbeat");
    expect(frames(response.payload).map((frame) => `${frame.event} ${frame.id}`)).toEqual(["run.state 0"]);
  });
});

describe("GET /api/runs/events", () => {
  it("sends one state per active run, with no ids, and heartbeats", async () => {
    await start({ heartbeatMs: 15 });
    seedDisk();
    seedRun("q1", { status: "queued", step: "queued" });
    seedRun("q2", { status: "running", step: "copying", startedAt: NOW, endedAt: null });
    seedRun("done", { status: "succeeded" });
    const streaming = get("/api/runs/events");
    await pause(60);

    await server.app.close();
    const response = await streaming;

    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("text/event-stream");
    expect(response.payload).not.toMatch(/^id:/m);
    expect(response.payload).toContain(": heartbeat");
    const sent = frames(response.payload).map((frame) => ({ event: frame.event, data: runsEventSchema.parse(frame.data) }));
    expect(sent.map((frame) => frame.event)).toEqual(["run.state", "run.state"]);
    expect(sent.map((frame) => frame.data.run.id).toSorted()).toEqual(["q1", "q2"]);
  });

  it("sends each change and the end of a run as a summary", async () => {
    await start();
    seedDisk();
    seedJob("j1");
    seedRun("f1", { status: "failed", errorCode: "failed", errorMessage: "No." });
    const streaming = get("/api/runs/events");
    await pause(20);
    await post("/api/runs/f1/seen");
    // Without a helper the run's wake fails at once, so the run ends.
    const { runId } = (await post("/api/jobs/j1/runs", { dryRun: false, keepAwake: false })).json<{ runId: string }>();
    await expect.poll(async () => runDetailSchema.parse((await get(`/api/runs/${runId}`)).json()).status).toBe("failed");
    await pause(20);

    await server.app.close();
    const sent = frames((await streaming).payload).map((frame) => runsEventSchema.parse(frame.data));

    expect(sent[0]).toEqual({ type: "run.state", run: expect.objectContaining({ id: "f1", notice: false }) });
    // The ended state comes first, then `run.ended`, so no stale state follows the end.
    expect(sent.at(-2)).toMatchObject({ type: "run.state", run: { id: runId, status: "failed" } });
    expect(sent.at(-1)).toMatchObject({ type: "run.ended", run: { id: runId, status: "failed" } });
  });

  it("sends a run the scheduler records as skipped, so its notice shows at once", async () => {
    await start();
    seedDisk();
    seedJob("j1");
    const streaming = get("/api/runs/events");
    await pause(20);
    const skipped = server.app.services.sync.runs.recordSkipped("j1", { reason: "missed", scheduledFor: NOW });
    await pause(20);

    await server.app.close();
    const sent = frames((await streaming).payload).map((frame) => runsEventSchema.parse(frame.data));

    expect(sent.at(-1)).toMatchObject({
      type: "run.ended",
      run: { id: skipped.id, status: "skipped", skipReason: "missed", notice: true },
    });
  });
});
