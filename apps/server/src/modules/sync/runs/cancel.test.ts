import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

describe("Cancel", () => {
  it("takes a queued run out of the queue and releases its lease", async () => {
    harness.holdCopies();
    const { run: first } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const { run: queued } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const copy = await harness.copy();

    await harness.runs.cancel(queued.id);
    expect(harness.runs.get(queued.id)).toMatchObject({ status: "cancelled", step: null, startedAt: null, notice: false });
    expect(stepsOf(queued.id)).toEqual([["queued", "cancelled"]]);
    expect(harness.disks.heldRuns()).toEqual([first.id]);
    expect(harness.runs.queue("d1").queued).toEqual([]);

    copy.finish();
    await expect(harness.ended(first.id)).resolves.toMatchObject({ status: "succeeded" });
  });

  it("stops a run that waits for its disk", async () => {
    harness.disks.holdWake("pool-d1");
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    await harness.reached(run.id, "waking");

    await harness.runs.cancel(run.id);
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "cancelled" });
    expect(stepsOf(run.id)).toEqual([
      ["queued", "done"],
      ["waking", "cancelled"],
      ["finishing", "done"],
    ]);
    expect(harness.disks.heldRuns()).toEqual([]);
  });

  it("stops a copy through the helper, then unmounts", async () => {
    harness.holdCopies();
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const copy = await harness.copy();
    copy.copied("a.jpg");

    await harness.runs.cancel(run.id);
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "cancelled", filesCopied: 1, notice: false });
    expect(copy.cancelCalls).toBe(1);
    expect(stepsOf(run.id).slice(-2)).toEqual([
      ["copying", "cancelled"],
      ["finishing", "done"],
    ]);
    expect(harness.helper.fakes.smb.mountTable().size).toBe(0);
    expect(harness.disks.heldRuns()).toEqual([]);
  });

  it("aborts the after-run hooks, and the run still succeeds with the hook's warning", async () => {
    let aborted = false;
    harness.runs.registerAfterRun("snapshots", async (context) => {
      context.step("snapshot");
      const { signal } = context;
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      aborted = signal.aborted;
      return { warning: { code: "snapshot-skipped", message: "The snapshot was not taken." } };
    });
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    await harness.reached(run.id, "snapshot");

    await harness.runs.cancel(run.id);
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "succeeded", warning: { code: "snapshot-skipped" } });
    expect(aborted).toBe(true);
  });

  it("refuses once the run is finishing, and once it ended", async () => {
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    const refusals: Promise<unknown>[] = [];
    const off = harness.runs.onRunActivity(run.id, (activity) => {
      if (activity.type === "state" && activity.run.step === "finishing")
        refusals.push(harness.runs.cancel(run.id).catch((error: unknown) => error));
    });
    await harness.ended(run.id);
    off();
    expect(await Promise.all(refusals)).toEqual([expect.objectContaining({ code: "finishing" })]);

    await expect(harness.runs.cancel(run.id)).rejects.toMatchObject({ code: "not-cancellable" });
    await expect(harness.runs.cancel("nope")).rejects.toMatchObject({ code: "not-found" });
  });
});
