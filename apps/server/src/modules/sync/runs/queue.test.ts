import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DiskError } from "../../disks/index.ts";
import { RunHarness } from "./test-kit.ts";

let harness: RunHarness;

beforeEach(async () => {
  harness = await RunHarness.start();
  harness.addDisk("d1", "tank");
});

afterEach(async () => {
  await harness.close();
});

describe("the pool queues", () => {
  it("runs one run of a pool at a time, in the order they were queued", async () => {
    harness.holdCopies();
    const first = harness.addJob({ name: "First" });
    const second = harness.addJob({ name: "Second" });
    const { run: one } = await harness.runs.start(first, { trigger: "manual" });
    const { run: two } = await harness.runs.start(second, { trigger: "manual" });

    const copy = await harness.copy(0);
    expect(harness.runs.queue("d1")).toMatchObject({ running: { id: one.id, step: "copying" }, queued: [{ id: two.id, step: "queued" }] });

    copy.finish();
    await harness.ended(one.id);
    (await harness.copy(1)).finish();
    await harness.ended(two.id);
    expect(Date.parse(harness.row(two.id).startedAt ?? "")).toBeGreaterThanOrEqual(Date.parse(harness.row(one.id).endedAt ?? ""));
  });

  it("runs different disks in parallel", async () => {
    harness.addDisk("d2", "tank2");
    harness.holdCopies();
    const { run: one } = await harness.runs.start(harness.addJob({ poolId: "pool-d1" }), { trigger: "manual" });
    const { run: two } = await harness.runs.start(harness.addJob({ poolId: "pool-d2" }), { trigger: "manual" });

    const [a, b] = [await harness.copy(0), await harness.copy(1)];
    expect(harness.runs.queue("d1").running?.id).toBe(one.id);
    expect(harness.runs.queue("d2").running?.id).toBe(two.id);
    a.finish();
    b.finish();
    await expect(harness.ended(one.id)).resolves.toMatchObject({ status: "succeeded" });
    await expect(harness.ended(two.id)).resolves.toMatchObject({ status: "succeeded" });
  });

  it("runs two Pools of one Disk in parallel, each through its own queue (sync 0008)", async () => {
    const [, second = ""] = harness.addDiskWithPools("d3", ["alpha", "beta"]);
    harness.holdCopies();
    const { run: a1 } = await harness.runs.start(harness.addJob({ name: "A1", poolId: "pool-d3" }), { trigger: "manual" });
    const { run: a2 } = await harness.runs.start(harness.addJob({ name: "A2", poolId: "pool-d3" }), { trigger: "manual" });
    const { run: b1 } = await harness.runs.start(harness.addJob({ name: "B1", poolId: second }), { trigger: "manual" });

    const [first, other] = [await harness.copy(0), await harness.copy(1)];
    expect(harness.disks.leasedPools.get(a1.id)).toBe("pool-d3");
    expect(harness.disks.leasedPools.get(b1.id)).toBe(second);
    expect(harness.row(a2.id).status).toBe("queued");
    // The Disk's queue shows both Pools' runs: a running one, and the other Pool's waiting run.
    const queue = harness.runs.queue("d3");
    expect([a1.id, b1.id]).toContain(queue.running?.id);
    expect(queue.queued.map((run) => run.id)).toEqual([a2.id]);
    first.finish();
    other.finish();
    await expect(harness.ended(a1.id)).resolves.toMatchObject({ status: "succeeded" });
    await expect(harness.ended(b1.id)).resolves.toMatchObject({ status: "succeeded", poolId: second, poolName: "beta" });
    (await harness.copy(2)).finish();
    await expect(harness.ended(a2.id)).resolves.toMatchObject({ status: "succeeded", poolId: "pool-d3", poolName: "alpha" });
  });

  it("copies the Pool's name and its Disks' labels into a queued run (sync 0008)", async () => {
    harness.holdCopies();
    const jobId = harness.addJob();
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });
    expect(run).toMatchObject({ poolId: "pool-d1", poolName: "tank", diskLabel: "Disk d1", diskIds: ["d1"] });
    expect(harness.row(run.id)).toMatchObject({ poolId: "pool-d1", poolName: "tank", diskLabel: "Disk d1" });
    // A rename after it was queued doesn't change the run: it keeps what it was queued with.
    harness.database.sqlite.prepare("update pools set name = 'renamed' where id = 'pool-d1'").run();
    harness.database.sqlite.prepare("update disks set label = 'Relabelled' where id = 'd1'").run();
    (await harness.copy()).finish();
    await expect(harness.ended(run.id)).resolves.toMatchObject({ poolName: "tank", diskLabel: "Disk d1" });
    const skipped = harness.runs.recordSkipped(jobId, { reason: "missed", scheduledFor: "2026-01-01T03:00:00.000Z" });
    expect(skipped).toMatchObject({ poolId: "pool-d1", poolName: "renamed", diskLabel: "Relabelled", diskIds: ["d1"] });
  });

  it("refuses a manual start of a busy job and records a scheduled one as skipped", async () => {
    harness.holdCopies();
    const jobId = harness.addJob();
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });

    await expect(harness.runs.start(jobId, { trigger: "manual" })).rejects.toMatchObject({ code: "already-active", runId: run.id });
    const scheduledFor = "2026-01-01T03:00:00.000Z";
    const skipped = await harness.runs.start(jobId, { trigger: "schedule", scheduledFor });
    expect(skipped).toMatchObject({
      skipped: true,
      run: { status: "skipped", skipReason: "already-running", trigger: "schedule", scheduledFor, notice: true },
    });
    expect(harness.row(skipped.run.id)).toMatchObject({ errorCode: "already-running", endedAt: expect.any(String) });

    await expect(harness.runs.start("nope", { trigger: "manual" })).rejects.toMatchObject({ code: "not-found" });
    (await harness.copy()).finish();
    await harness.ended(run.id);
  });

  it("records a missed schedule as skipped", async () => {
    await harness.runs.ready;
    const jobId = harness.addJob();
    const run = harness.runs.recordSkipped(jobId, { reason: "missed", scheduledFor: "2026-01-01T03:00:00.000Z" });
    expect(run).toMatchObject({ status: "skipped", skipReason: "missed", trigger: "schedule" });
    expect(() => harness.runs.recordSkipped("nope", { reason: "missed", scheduledFor: "2026-01-01T03:00:00.000Z" })).toThrow(
      expect.objectContaining({ code: "not-found" }),
    );
  });

  it("fails every queued run of the disk with the disk's message when waking fails, releasing their leases", async () => {
    const open = harness.disks.holdWake("pool-d1");
    harness.disks.failWake("pool-d1", new DiskError("not-found", "The disk is not plugged in."));
    const { run: one } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const { run: two } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    expect(harness.disks.heldRuns()).toEqual([one.id, two.id]);

    open();
    const error = { code: "wake-failed", message: "The disk is not plugged in." };
    await expect(harness.ended(one.id)).resolves.toMatchObject({ status: "failed", error });
    await expect(harness.ended(two.id)).resolves.toMatchObject({ status: "failed", error, startedAt: null });
    expect(harness.disks.heldRuns()).toEqual([]);
    expect(harness.disks.leaseLog).toEqual([`acquire ${one.id}`, `acquire ${two.id}`, `release ${two.id}`, `release ${one.id}`]);
  });

  it("takes a run lease with keepAwake at the start and releases it at the end", async () => {
    harness.holdCopies();
    const acquired: { keepAwake: boolean }[] = [];
    const acquireRun = harness.disks.leases.acquireRun;
    harness.disks.leases.acquireRun = (poolId, options) => {
      acquired.push({ keepAwake: options.keepAwake });
      return acquireRun(poolId, options);
    };
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual", keepAwake: true });
    expect(acquired).toEqual([{ keepAwake: true }]);
    expect(harness.disks.heldRuns()).toEqual([run.id]);

    (await harness.copy()).finish();
    await harness.ended(run.id);
    expect(harness.disks.heldRuns()).toEqual([]);
  });

  it("starts a disabled job by hand", async () => {
    const jobId = harness.addJob();
    harness.database.sqlite.prepare("update sync_jobs set enabled = 0 where id = ?").run(jobId);
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "succeeded" });
  });
});
