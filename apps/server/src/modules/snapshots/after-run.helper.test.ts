import { saveRetention } from "@notlost/core";
import { ZfsOperationFailed } from "@notlost/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HelperError, type HelperClient } from "../../helper/index.ts";
import { DiskError } from "../disks/index.ts";
import { RunHarness } from "../sync/runs/test-kit.ts";
import { createSnapshotService } from "./snapshot-service.ts";

const AUTO_NAME = /^notlost-auto-\d{8}T\d{6}Z$/;

let harness: RunHarness;
/** The real destroys, by name, in the order they started; and how many ran at once at most. */
let destroys: string[];
let mostAtOnce: number;
let failDestroyOf: string | undefined;

/** The snapshot service's helper: records the real destroys and fails the one named in `failDestroyOf`. */
function recording(client: HelperClient): HelperClient {
  let running = 0;
  return {
    ...client,
    async call(operation, args, options) {
      const real = operation === "zfs.destroySnapshots" && !Reflect.get(args, "dryRun");
      if (!real) return client.call(operation, args, options);
      const names: unknown = Reflect.get(args, "names");
      const name = Array.isArray(names) ? names.join(",") : "";
      destroys.push(name);
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      try {
        if (name === failDestroyOf) throw new HelperError("CommandFailed", `cannot destroy snapshot tank@${name}: dataset is busy`);
        return await client.call(operation, args, options);
      } finally {
        running -= 1;
      }
    },
  };
}

beforeEach(async () => {
  destroys = [];
  mostAtOnce = 0;
  failDestroyOf = undefined;
  harness = await RunHarness.start();
  harness.addDisk("d1", "tank");
  createSnapshotService({
    database: harness.database,
    helper: recording(harness.client),
    disks: {
      requireAwake: () => {
        throw new DiskError("asleep", "Only the hook runs here.");
      },
      leases: { touchHand: () => undefined },
    },
    audit: { record: (entry) => void harness.audit.push(entry) },
    clock: harness.clock,
    runs: harness.runs,
  });
});

afterEach(async () => {
  await harness.close();
});

const names = async (): Promise<string[]> => [...new Set((await harness.helper.fakes.zfs.listSnapshots("tank")).map((one) => one.name))];

function seedOld(...dates: string[]): string[] {
  return dates.map((date) => {
    const name = `notlost-auto-${date}T000000Z`;
    const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T00:00:00Z`;
    harness.helper.fakes.zfs.addSnapshot({ dataset: "tank", name, createdAtEpochSeconds: Date.parse(iso) / 1000, usedBytes: 10 });
    return name;
  });
}

describe("the snapshot after a run", () => {
  it("is taken after a succeeded run, and its name is stored on the run", async () => {
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });

    const ended = await harness.ended(run.id);
    expect(ended).toMatchObject({
      status: "succeeded",
      warning: null,
      snapshotName: expect.stringMatching(AUTO_NAME),
      plannedSteps: ["waking", "mounting", "copying", "snapshot", "pruning", "finishing"],
    });
    expect(harness.row(run.id).snapshotName).toBe(ended.snapshotName);
    expect(await names()).toEqual([ended.snapshotName]);
    expect(harness.audit).toEqual([]);
  });

  it("is not taken after a dry run, a failed run or a cancelled one", async () => {
    const { run: dry } = await harness.runs.start(harness.addJob(), { trigger: "manual", dryRun: true });
    await expect(harness.ended(dry.id)).resolves.toMatchObject({ status: "succeeded", snapshotName: null });

    harness.helper.fakes.rsync.failNext({ exitCode: 23, errors: [] });
    const { run: failed } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    await expect(harness.ended(failed.id)).resolves.toMatchObject({ status: "failed", snapshotName: null });

    harness.holdCopies();
    const { run: cancelled } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    await harness.copy();
    await harness.runs.cancel(cancelled.id);
    await expect(harness.ended(cancelled.id)).resolves.toMatchObject({ status: "cancelled", snapshotName: null });

    expect(await names()).toEqual([]);
  });

  it("warns when it fails, and then does not prune", async () => {
    const old = seedOld("20200101");
    saveRetention(harness.database.db, "d1", { days: 1, weeks: 0, months: 0 });
    harness.helper.fakes.zfs.failures.failNext("createSnapshot", new ZfsOperationFailed("unknown", "cannot create snapshot: out of space"));
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });

    await expect(harness.ended(run.id)).resolves.toMatchObject({
      status: "succeeded",
      snapshotName: null,
      warning: { code: "snapshot-failed", message: expect.stringContaining("out of space") },
    });
    expect(await names()).toEqual(old);
    expect(destroys).toEqual([]);
    expect(harness.audit).toEqual([]);
  });

  it("prunes one snapshot at a time, past a failure, with one audit entry and a warning", async () => {
    const old = seedOld("20200101", "20200102", "20200103");
    saveRetention(harness.database.db, "d1", { days: 1, weeks: 0, months: 0 });
    failDestroyOf = old[1];
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });

    const ended = await harness.ended(run.id);
    expect(ended).toMatchObject({
      status: "succeeded",
      snapshotName: expect.stringMatching(AUTO_NAME),
      warning: { code: "prune-failed", message: expect.stringContaining("dataset is busy") },
    });
    expect(destroys).toEqual(old);
    expect(mostAtOnce).toBe(1);
    expect(await names()).toEqual([old[1], ended.snapshotName]);
    expect(harness.audit).toEqual([
      {
        action: "snapshot-prune",
        disk: { id: "d1", name: "Disk d1" },
        result: "failed",
        detail: expect.stringContaining(`${old[0]}: removed; ${old[1]}: failed: `),
      },
    ]);
    const log = harness.runs.log(run.id, { limit: 1000, errorsOnly: false }).lines.map((line) => line.text);
    expect(log).toContain(`Removed ${old[2]}.`);
    expect(ended.steps.map((step) => step.step)).toEqual(["queued", "waking", "mounting", "copying", "snapshot", "pruning", "finishing"]);
  });
});
