import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AfterRunContext, AfterRunHook } from "../types.ts";
import { runAfterRunHooks } from "./after-run.ts";
import { RunHarness } from "./test-kit.ts";

let harness: RunHarness;

beforeEach(async () => {
  harness = await RunHarness.start();
  harness.addDisk("d1", "tank");
});

afterEach(async () => {
  await harness.close();
});

describe("after-run hooks", () => {
  it("run in order after a succeeded run, inside its lease, with the run, the job and the disk", async () => {
    const seen: { name: string; context: AfterRunContext; leased: string[] }[] = [];
    harness.runs.registerAfterRun("snapshot", async (context) => {
      seen.push({ name: "snapshot", context, leased: harness.disks.heldRuns() });
      context.step("snapshot");
      context.log("info", "Took notlost-auto-20260101T000000Z.");
      return { snapshot: { dataset: "tank/photos", name: "notlost-auto-20260101T000000Z" } };
    });
    harness.runs.registerAfterRun("pruning", async (context) => {
      seen.push({ name: "pruning", context, leased: harness.disks.heldRuns() });
      context.step("pruning");
    });
    const jobId = harness.addJob({ name: "Photos" });
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });

    const ended = await harness.ended(run.id);
    expect(ended).toMatchObject({
      status: "succeeded",
      snapshotName: "notlost-auto-20260101T000000Z",
      snapshotDataset: "tank/photos",
      plannedSteps: ["queued", "waking", "mounting", "copying", "snapshot", "pruning", "finishing"],
    });
    expect(seen.map(({ name, leased }) => ({ name, leased }))).toEqual([
      { name: "snapshot", leased: [run.id] },
      { name: "pruning", leased: [run.id] },
    ]);
    expect(seen[0]?.context).toMatchObject({
      run: { id: run.id, status: "running" },
      job: { id: jobId, name: "Photos" },
      pool: { poolId: "pool-d1", poolName: "tank", poolGuid: expect.any(String) },
    });
    expect(ended.steps.map((step) => step.step)).toEqual(["queued", "waking", "mounting", "copying", "snapshot", "pruning", "finishing"]);
    expect(harness.runs.log(run.id, { limit: 1000, errorsOnly: false }).lines.map((line) => line.text)).toContain(
      "Took notlost-auto-20260101T000000Z.",
    );
    expect(harness.disks.heldRuns()).toEqual([]);
  });

  it("turn a throw or a warning into the run's warning, the first one winning, without failing it", async () => {
    const calls: string[] = [];
    harness.runs.registerAfterRun("snapshot", async (context) => {
      calls.push("snapshot");
      context.step("snapshot");
      throw new Error("zfs snapshot failed");
    });
    harness.runs.registerAfterRun("pruning", async () => {
      calls.push("pruning");
      return { warning: { code: "pruning-failed", message: "Pruning failed." } };
    });
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });

    await expect(harness.ended(run.id)).resolves.toMatchObject({
      status: "succeeded",
      warning: { code: "after-run-failed", message: "snapshot: zfs snapshot failed" },
      notice: true,
    });
    expect(calls).toEqual(["snapshot", "pruning"]);
    expect(harness.row(run.id).steps.find((step) => step.step === "snapshot")?.outcome).toBe("warning");
    expect(
      harness.runs
        .log(run.id, { limit: 1000, errorsOnly: false })
        .lines.filter((line) => line.kind === "warning")
        .map((line) => line.text),
    ).toEqual(["snapshot: zfs snapshot failed", "Pruning failed."]);
  });

  it("do not run after a failed run", async () => {
    const calls: string[] = [];
    harness.runs.registerAfterRun("snapshot", async () => {
      calls.push("snapshot");
    });
    harness.helper.fakes.rsync.failNext({ exitCode: 23, errors: [] });
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "failed" });
    expect(calls).toEqual([]);
  });

  it("left out because the signal was already aborted are a warning, not silently missing", async () => {
    const calls: string[] = [];
    const warnings: unknown[] = [];
    const hooks = new Map<string, AfterRunHook>([
      ["snapshot", async () => void calls.push("snapshot")],
      ["pruning", async () => void calls.push("pruning")],
    ]);
    let captured: AfterRunContext | undefined;
    harness.runs.registerAfterRun("capture", async (context) => {
      captured = context;
    });
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    await harness.ended(run.id);
    if (captured === undefined) throw new Error("The after-run hook did not run.");
    const context: AfterRunContext = { ...captured, signal: AbortSignal.abort() };
    await runAfterRunHooks(hooks, context, { warning: (warning) => void warnings.push(warning), snapshot: () => undefined });
    expect(calls).toEqual([]);
    expect(warnings).toEqual([{ code: "after-run-skipped", message: expect.stringContaining("snapshot, pruning") }]);
  });

  it("refuse a second hook of the same name", () => {
    harness.runs.registerAfterRun("snapshot", async () => undefined);
    expect(() => {
      harness.runs.registerAfterRun("snapshot", async () => undefined);
    }).toThrow(/registered already/);
  });
});
