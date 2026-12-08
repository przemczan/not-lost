import { randomUUID } from "node:crypto";
import { updateSyncRun } from "@notlost/core";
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

const copiedLines = (runId: string) =>
  harness.runs
    .log(runId, { limit: 1000, errorsOnly: false })
    .lines.filter((line) => line.kind === "copied")
    .map((line) => line.text);

/** Starts a held copy, lets it store `stored` lines, and stops the server while the copy goes on. */
async function copyLeftRunning(stored: readonly string[]): Promise<{ runId: string; copy: Awaited<ReturnType<RunHarness["copy"]>> }> {
  harness.holdCopies();
  const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
  const copy = await harness.copy();
  copy.copied(...stored);
  await vi.waitFor(() => {
    expect(copiedLines(run.id)).toHaveLength(stored.length);
  });
  await harness.stop();
  return { runId: run.id, copy };
}

describe("restart recovery", () => {
  it("gives queued rows their leases back once ready, and runs them", async () => {
    const open = harness.disks.holdWake("pool-d1");
    const jobId = harness.addJob();
    const first = harness.insertRun(jobId, { status: "queued", step: "queued" });
    const second = harness.insertRun(harness.addJob(), { status: "queued", step: "queued" });

    await harness.runs.ready;
    expect(harness.disks.heldRuns().toSorted()).toEqual([first, second].toSorted());
    open();
    await expect(harness.ended(first)).resolves.toMatchObject({ status: "succeeded" });
    await expect(harness.ended(second)).resolves.toMatchObject({ status: "succeeded" });
    expect(harness.disks.heldRuns()).toEqual([]);
  });

  it("attaches to a copy still running, replaying from the stored seq without losing or doubling a line", async () => {
    const { runId, copy } = await copyLeftRunning(["a", "b", "c"]);
    expect(harness.row(runId)).toMatchObject({ status: "running", step: "copying", helperSeq: 3 });
    copy.copied("d", "e");
    // As if the last batch's helper_seq had not been stored: the helper replays lines the run already has.
    updateSyncRun(harness.database.db, runId, { helperSeq: 1 });

    const runs = await harness.restart();
    const published: string[] = [];
    runs.onRunActivity(runId, (activity) => {
      if (activity.type === "log" && activity.line.kind === "copied") published.push(activity.line.text);
    });
    await runs.ready;
    await vi.waitFor(() => {
      expect(copiedLines(runId)).toEqual(["a", "b", "c", "d", "e"]);
    });
    copy.finish({ stats: { filesTransferred: 5, bytesTransferred: 50, filesDeleted: 0 } });

    await expect(harness.ended(runId)).resolves.toMatchObject({ status: "succeeded", filesCopied: 5 });
    expect(published).toEqual(["d", "e"]);
    expect(copiedLines(runId)).toEqual(["a", "b", "c", "d", "e"]);
    expect(harness.helper.fakes.smb.mountTable().size).toBe(0);
    expect(harness.disks.heldRuns()).toEqual([]);
  });

  it("reads the result of a copy that finished while no server watched", async () => {
    const { runId, copy } = await copyLeftRunning(["a"]);
    copy.copied("b");
    copy.finish({ exitCode: 24, stats: { filesTransferred: 2, bytesTransferred: 2, filesDeleted: 0 } });
    await vi.waitFor(async () => {
      const { runs } = await harness.client.call("rsync.list", {});
      expect(runs[0]?.state).toBe("finished");
    });

    await harness.restart();
    await expect(harness.ended(runId)).resolves.toMatchObject({ status: "succeeded", warning: { code: "files-vanished" } });
    expect(copiedLines(runId)).toEqual(["a", "b"]);
  });

  it("marks a running run interrupted when the helper no longer knows its copy, or it never started one", async () => {
    const jobId = harness.addJob();
    const unknown = harness.insertRun(jobId, {
      status: "running",
      step: "copying",
      helperHandle: randomUUID(),
      mountId: randomUUID(),
      copySeqBase: 4,
      progressFiles: 7,
    });
    const mounting = harness.insertRun(harness.addJob(), { status: "running", step: "mounting", mountId: randomUUID() });

    await harness.runs.ready;
    expect(harness.runs.get(unknown)).toMatchObject({ status: "failed", error: { code: "interrupted" }, filesCopied: 7 });
    expect(harness.runs.get(mounting)).toMatchObject({ status: "failed", error: { code: "interrupted" }, filesCopied: null });
    expect(harness.disks.heldRuns()).toEqual([]);
  });

  it("marks a reattached run interrupted when its copy is stopped without the server asking", async () => {
    const { runId } = await copyLeftRunning(["a"]);
    const runs = await harness.restart();
    await runs.ready;
    const other = createHelperClient({ socketPath: harness.helper.socketPath });
    await other.call("rsync.cancel", { handle: harness.row(runId).helperHandle ?? "" });

    await expect(harness.ended(runId)).resolves.toMatchObject({ status: "failed", error: { code: "interrupted" } });
    expect(harness.helper.fakes.smb.mountTable().size).toBe(0);
  });
});
