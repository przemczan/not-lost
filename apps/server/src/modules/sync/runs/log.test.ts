import { appendRunBatch, listRunLog } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RUN_LOG_BATCH_LINES, RUN_LOG_HEAD_LINES, RUN_LOG_MAX_LINES, RUN_LOG_RETENTION_DAYS } from "./limits.ts";
import { RunHarness } from "./test-kit.ts";

vi.mock("@notlost/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@notlost/core")>();
  return { ...core, appendRunBatch: vi.fn<typeof core.appendRunBatch>(core.appendRunBatch) };
});

let harness: RunHarness;

beforeEach(async () => {
  vi.mocked(appendRunBatch).mockClear();
  harness = await RunHarness.start();
  harness.addDisk("d1", "tank");
});

afterEach(async () => {
  await harness.close();
});

describe("the run log", () => {
  it("stores each line, with the counters it changes, before publishing it", async () => {
    harness.holdCopies();
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const copy = await harness.copy();
    const checks: { seq: number; stored: boolean; filesOnRow: number | null; copiedStored: number }[] = [];
    harness.runs.onRunActivity(run.id, (activity) => {
      if (activity.type !== "log" || activity.line.kind !== "copied") return;
      const stored = listRunLog(harness.database.db, run.id, { limit: 1000, errorsOnly: false }).lines;
      checks.push({
        seq: activity.line.seq,
        stored: stored.some((line) => line.seq === activity.line.seq),
        filesOnRow: harness.row(run.id).progressFiles,
        copiedStored: stored.filter((line) => line.kind === "copied").length,
      });
    });

    copy.emit({ type: "progress", bytes: 10, percent: 50, bytesPerSecond: 5 });
    copy.copied("a.jpg", "b.jpg");
    await vi.waitFor(() => {
      expect(checks).toHaveLength(2);
    });
    copy.copied("c.jpg");
    copy.finish({ stats: { filesTransferred: 3, bytesTransferred: 30, filesDeleted: 0 } });
    await harness.ended(run.id);

    expect(checks.map(({ stored }) => stored)).toEqual([true, true, true]);
    for (const check of checks) expect(check.filesOnRow).toBe(check.copiedStored);
  });

  it("publishes the progress after it is stored with its batch", async () => {
    harness.holdCopies();
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const copy = await harness.copy();
    const progress: { published: unknown; onRow: number | null }[] = [];
    harness.runs.onRunActivity(run.id, (activity) => {
      if (activity.type === "progress") progress.push({ published: activity.progress.bytes, onRow: harness.row(run.id).progressBytes });
    });

    copy.copied("a.jpg");
    copy.emit({ type: "progress", bytes: 1234, percent: 40, bytesPerSecond: 99.6 });
    await vi.waitFor(() => {
      expect(progress).toEqual([{ published: 1234, onRow: 1234 }]);
    });
    expect(harness.runs.get(run.id)?.progress).toEqual({
      bytes: 1234,
      percent: 40,
      bytesPerSecond: 100,
      files: 1,
      deleted: 0,
      currentFile: "a.jpg",
    });

    copy.finish();
    await harness.ended(run.id);
  });

  it("commits many lines in batches and passes the cap to the store", async () => {
    harness.holdCopies();
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const copy = await harness.copy();
    copy.copied(...Array.from({ length: 1200 }, (_, index) => `file-${index}`));
    copy.finish();
    await harness.ended(run.id);

    const calls = vi.mocked(appendRunBatch).mock.calls.map(([, batch]) => batch);
    expect(calls.every((batch) => batch.limits.maxLines === RUN_LOG_MAX_LINES && batch.limits.headLines === RUN_LOG_HEAD_LINES)).toBe(true);
    expect(Math.max(...calls.map((batch) => batch.lines.length))).toBe(RUN_LOG_BATCH_LINES);
    expect(harness.row(run.id).progressFiles).toBeNull();
    expect(harness.runs.log(run.id, { limit: 1000, errorsOnly: false, after: 0 }).lines).toHaveLength(1000);
    expect(harness.row(run.id).logSeq).toBeGreaterThan(1200);
  });

  it("removes the lines of runs that ended 90 days ago and keeps their summary", async () => {
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    await harness.ended(run.id);
    expect(harness.runs.log(run.id, { limit: 1000, errorsOnly: false }).lines.length).toBeGreaterThan(0);

    harness.offsetMs = (RUN_LOG_RETENTION_DAYS - 1) * 24 * 60 * 60 * 1000;
    await (
      await harness.restart()
    ).ready;
    expect(harness.runs.log(run.id, { limit: 1000, errorsOnly: false }).logRemovedAt).toBeNull();

    harness.offsetMs = (RUN_LOG_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000;
    await (
      await harness.restart()
    ).ready;
    expect(harness.runs.log(run.id, { limit: 1000, errorsOnly: false })).toMatchObject({ lines: [], logRemovedAt: expect.any(String) });
    expect(harness.runs.get(run.id)).toMatchObject({ status: "succeeded", filesCopied: 0, exitCode: 0 });
  });

  it("answers not-found for the log of an unknown run", async () => {
    await harness.runs.ready;
    expect(() => harness.runs.log("nope", { limit: 10, errorsOnly: false })).toThrow(expect.objectContaining({ code: "not-found" }));
  });
});
