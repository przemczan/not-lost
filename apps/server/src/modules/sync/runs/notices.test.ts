import type { RunSummary } from "@notlost/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SmbOperationFailed } from "@notlost/host";
import { RunHarness } from "./test-kit.ts";

let harness: RunHarness;

beforeEach(async () => {
  harness = await RunHarness.start();
  harness.addDisk("d1", "tank");
});

afterEach(async () => {
  await harness.close();
});

describe("run notices", () => {
  it("count the unseen failed, skipped and warning runs, and marking them seen lowers the count", async () => {
    const jobId = harness.addJob();
    const { run: succeeded } = await harness.runs.start(jobId, { trigger: "manual" });
    await harness.ended(succeeded.id);
    harness.helper.fakes.rsync.failNext({ exitCode: 23, errors: [] });
    const { run: failed } = await harness.runs.start(jobId, { trigger: "manual" });
    await harness.ended(failed.id);
    harness.helper.fakes.smb.failures.failNext("unmount", new SmbOperationFailed("mount-failed", "umount: target is busy"));
    const { run: warned } = await harness.runs.start(jobId, { trigger: "manual" });
    await harness.ended(warned.id);
    const skipped = harness.runs.recordSkipped(jobId, { reason: "missed", scheduledFor: "2026-01-01T03:00:00.000Z" });
    expect(harness.notices.unseenCount()).toBe(3);

    const changes: RunSummary[] = [];
    harness.runs.onRunChange((run) => changes.push(run));
    harness.runs.markSeen({ runIds: [failed.id, succeeded.id] });
    expect(harness.notices.unseenCount()).toBe(2);
    expect(new Map(changes.map((run) => [run.id, run.notice]))).toEqual(
      new Map([
        [succeeded.id, false],
        [failed.id, false],
      ]),
    );
    expect(harness.runs.get(failed.id)).toMatchObject({ seen: true, notice: false });

    changes.length = 0;
    harness.runs.markSeen({ all: true });
    expect(harness.notices.unseenCount()).toBe(0);
    expect(changes.map((run) => run.id).toSorted()).toEqual([warned.id, skipped.id].toSorted());
  });
});
