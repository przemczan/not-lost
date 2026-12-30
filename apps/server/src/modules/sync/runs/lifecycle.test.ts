import { deleteSyncJob, updateSyncJob, updateSyncRun } from "@notlost/core";
import { SmbOperationFailed } from "@notlost/host";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHelperClient } from "../../../helper/index.ts";
import { RunHarness } from "./test-kit.ts";

let harness: RunHarness;

beforeEach(async () => {
  harness = await RunHarness.start();
  harness.addDisk("d1", "tank");
});

afterEach(async () => {
  await harness.close();
});

const stepsOf = (runId: string) => harness.row(runId).steps.map(({ step, outcome }) => [step, outcome]);

describe("a run's lifecycle", () => {
  it("goes through its steps in order, copies, unmounts and counts from rsync's stats", async () => {
    harness.shareFiles({ "a.jpg": 10, "b.jpg": 20 });
    const jobId = harness.addJob({ excludes: ["*.tmp"] });
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });

    const ended = await harness.ended(run.id);
    expect(ended).toMatchObject({
      status: "succeeded",
      step: null,
      filesCopied: 2,
      bytesCopied: 30,
      filesDeleted: 0,
      exitCode: 0,
      error: null,
      warning: null,
      progress: null,
      plannedSteps: ["queued", "waking", "mounting", "copying", "finishing"],
      settings: { address: "//nas/photos", sourceSubpath: "", mirror: false, excludes: ["*.tmp"] },
    });
    expect(stepsOf(run.id)).toEqual([
      ["queued", "done"],
      ["waking", "done"],
      ["mounting", "done"],
      ["copying", "done"],
      ["finishing", "done"],
    ]);
    expect(ended.startedAt).not.toBeNull();
    expect(harness.helper.fakes.smb.mountTable().size).toBe(0);
    const { lines } = harness.runs.log(run.id, { limit: 1000, errorsOnly: false });
    expect(lines.map((line) => `${line.kind} ${line.text}`)).toEqual([
      "info Queued by hand.",
      "info Waking the disk.",
      "info Mounting the share.",
      "info Copying.",
      "copied a.jpg",
      "copied b.jpg",
      "info Finishing.",
      "info The run succeeded.",
    ]);
    // rsync's progress events take helper seqs too, so its lines leave gaps; the server's lines follow the newest.
    expect(lines.map((line) => line.seq)).toEqual([1, 2, 3, 4, 5, 7, 8, 9]);
    expect(harness.row(run.id)).toMatchObject({ copySeqBase: 4, helperSeq: 4, logSeq: 9 });
  });

  it("unmounts after a failed copy and marks the step that failed", async () => {
    harness.helper.fakes.rsync.failNext({ exitCode: 23, errors: ['rsync: send_files failed to open "x": Permission denied (13)'] });
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });

    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "failed", exitCode: 23, error: { code: "partial-transfer" } });
    expect(stepsOf(run.id).slice(-2)).toEqual([
      ["copying", "failed"],
      ["finishing", "done"],
    ]);
    expect(harness.helper.fakes.smb.mountTable().size).toBe(0);
    expect(harness.runs.log(run.id, { limit: 1000, errorsOnly: true }).lines.map((line) => line.text)).toEqual([
      'rsync: send_files failed to open "x": Permission denied (13)',
      "Some files could not be copied. The log lists them.",
    ]);
  });

  it("maps each of rsync's exit codes through the helper", async () => {
    const jobId = harness.addJob();
    const table: [number, string, string | null][] = [
      [0, "succeeded", null],
      [24, "succeeded", "files-vanished"],
      [23, "failed", "partial-transfer"],
      [1, "failed", "rsync-failed"],
      [11, "failed", "rsync-failed"],
      [30, "failed", "rsync-failed"],
    ];
    for (const [exitCode, status, code] of table) {
      harness.helper.fakes.rsync.failNext({ exitCode, errors: [] });
      const { run } = await harness.runs.start(jobId, { trigger: "manual" });
      const ended = await harness.ended(run.id);
      expect({ exitCode, status: ended.status, code: ended.error?.code ?? ended.warning?.code ?? null }).toEqual({
        exitCode,
        status,
        code,
      });
    }
  });

  it("fails as interrupted when the copy is cancelled by someone else, and as rsync-failed when rsync cannot run", async () => {
    harness.holdCopies();
    const jobId = harness.addJob();
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });
    await harness.copy(0);
    // The helper starts the copy before the server has its handle.
    const handle = await vi.waitFor(() => {
      const stored = harness.row(run.id).helperHandle;
      expect(stored).not.toBeNull();
      return stored ?? "";
    });
    const other = createHelperClient({ socketPath: harness.helper.socketPath });
    await other.call("rsync.cancel", { handle });
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "failed", error: { code: "interrupted" } });

    const { run: second } = await harness.runs.start(jobId, { trigger: "manual" });
    (await harness.copy(1)).fail(new Error("spawn rsync ENOENT"));
    await expect(harness.ended(second.id)).resolves.toMatchObject({ status: "failed", error: { code: "rsync-failed" } });
    expect(harness.helper.fakes.smb.mountTable().size).toBe(0);
  });

  it("refuses a mirror run on an empty share as source-empty, a dry run too", async () => {
    harness.emptyShare = true;
    const jobId = harness.addJob({ mirror: true });
    for (const dryRun of [false, true]) {
      const { run } = await harness.runs.start(jobId, { trigger: "manual", dryRun });
      await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "failed", dryRun, error: { code: "source-empty" } });
    }
    expect(harness.helper.fakes.smb.mountTable().size).toBe(0);

    const { run } = await harness.runs.start(harness.addJob({ mirror: false }), { trigger: "manual" });
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "succeeded" });
  });

  it("fails as share-mount-failed when the share does not mount, and as locked on a locked disk", async () => {
    harness.helper.fakes.smb.failures.failNext("mount", new SmbOperationFailed("unreachable", "mount error(113): could not connect"));
    const jobId = harness.addJob();
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "failed", error: { code: "share-mount-failed" } });
    expect(stepsOf(run.id).at(-2)).toEqual(["mounting", "failed"]);

    harness.disks.lock("pool-d1");
    const { run: locked } = await harness.runs.start(jobId, { trigger: "manual" });
    await expect(harness.ended(locked.id)).resolves.toMatchObject({ status: "failed", error: { code: "locked" }, settings: null });
  });

  it("warns when the share does not unmount, without failing the run", async () => {
    harness.helper.fakes.smb.failures.failNext("unmount", new SmbOperationFailed("mount-failed", "umount: target is busy"));
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "succeeded", warning: { code: "unmount-failed" }, notice: true });
    expect(stepsOf(run.id).at(-2)).toEqual(["copying", "warning"]);
  });

  it("keeps the settings it left the queue with when the job is edited during the run", async () => {
    harness.holdCopies();
    const jobId = harness.addJob({ destinationPath: "backups/old", excludes: ["a"] });
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });
    const copy = await harness.copy();

    updateSyncJob(harness.database.db, jobId, {
      job: { destinationPath: "backups/new", excludes: ["b"], mirror: true, automaticSnapshots: false },
    });
    copy.finish();
    await expect(harness.ended(run.id)).resolves.toMatchObject({
      settings: { destinationPath: "backups/old", excludes: ["a"], mirror: false, automaticSnapshots: true },
    });
  });

  it("plans no snapshot while the job has automatic snapshots off, queued or ended, and follows the job until it leaves the queue", async () => {
    harness.runs.registerAfterRun("snapshots", async () => undefined);
    harness.holdCopies();
    const { run: first } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const firstCopy = await harness.copy(0);
    const jobId = harness.addJob({ automaticSnapshots: false });
    const { run: queued } = await harness.runs.start(jobId, { trigger: "manual" });

    const without = ["queued", "waking", "mounting", "copying", "finishing"];
    const withSnapshot = ["queued", "waking", "mounting", "copying", "snapshot", "pruning", "finishing"];
    expect(harness.runs.get(queued.id)).toMatchObject({ status: "queued", settings: null, plannedSteps: without });
    updateSyncJob(harness.database.db, jobId, { job: { automaticSnapshots: true } });
    expect(harness.runs.get(queued.id)?.plannedSteps).toEqual(withSnapshot);
    updateSyncJob(harness.database.db, jobId, { job: { automaticSnapshots: false } });

    firstCopy.finish();
    await expect(harness.ended(first.id)).resolves.toMatchObject({ plannedSteps: withSnapshot });
    const secondCopy = await harness.copy(1);
    updateSyncJob(harness.database.db, jobId, { job: { automaticSnapshots: true } });
    secondCopy.finish();
    await expect(harness.ended(queued.id)).resolves.toMatchObject({ settings: { automaticSnapshots: false }, plannedSteps: without });
  });

  it("plans the snapshot of a run stored before the setting existed", async () => {
    harness.runs.registerAfterRun("snapshots", async () => undefined);
    const jobId = harness.addJob();
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });
    await harness.ended(run.id);
    updateSyncRun(harness.database.db, run.id, {
      settings: { address: "//nas/photos", sourceSubpath: "", destinationPath: "x", mirror: false, excludes: [] },
    });
    updateSyncJob(harness.database.db, jobId, { job: { automaticSnapshots: false } });

    expect(harness.runs.get(run.id)).toMatchObject({
      settings: { automaticSnapshots: true },
      plannedSteps: ["queued", "waking", "mounting", "copying", "snapshot", "pruning", "finishing"],
    });
  });

  it("runs no after-run hook for a dry run and plans no snapshot for it", async () => {
    const calls: string[] = [];
    harness.runs.registerAfterRun("snapshots", async ({ run }) => {
      calls.push(run.id);
    });
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual", dryRun: true });
    await expect(harness.ended(run.id)).resolves.toMatchObject({
      status: "succeeded",
      dryRun: true,
      plannedSteps: ["queued", "waking", "mounting", "copying", "finishing"],
    });
    expect(calls).toEqual([]);
    expect(harness.runs.log(run.id, { limit: 1000, errorsOnly: false }).lines.map((line) => line.text)).toContain(
      "Comparing as a dry run: nothing changes on the disk.",
    );
  });

  it("fails a run whose job was deleted before it left the queue", async () => {
    const open = harness.disks.holdWake("pool-d1");
    const jobId = harness.addJob();
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });
    deleteSyncJob(harness.database.db, jobId);
    open();
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "failed", jobId: null, error: { code: "failed" } });
  });

  it("fails a queued run whose job moved to another pool, without mounting the share", async () => {
    harness.addDisk("d2", "vault");
    const open = harness.disks.holdWake("pool-d1");
    const jobId = harness.addJob();
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });
    updateSyncJob(harness.database.db, jobId, { job: { poolId: "pool-d2" } });
    open();
    await expect(harness.ended(run.id)).resolves.toMatchObject({
      status: "failed",
      poolId: "pool-d1",
      poolName: "tank",
      settings: null,
      error: { code: "failed" },
    });
    expect(stepsOf(run.id).map(([step]) => step)).not.toContain("mounting");
  });
});
