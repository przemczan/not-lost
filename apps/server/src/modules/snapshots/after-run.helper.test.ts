import { savePoolRetention, updateSyncJob } from "@notlost/core";
import { ZfsOperationFailed } from "@notlost/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HelperError, type HelperClient } from "../../helper/index.ts";
import { DiskError } from "../disks/index.ts";
import { RunHarness } from "../sync/runs/test-kit.ts";
import { createSnapshotService } from "./snapshot-service.ts";

const AUTO_NAME = /^notlost-auto-\d{8}T\d{6}Z$/;

let harness: RunHarness;
/** The real destroys, each as its `dataset@name` targets, in the order they started; and how many ran at once at most. */
let destroys: string[];
let mostAtOnce: number;
let failDestroyOf: string | undefined;

/** The snapshot service's helper: records the real destroys and fails the one whose `dataset@name` is `failDestroyOf`. */
function recording(client: HelperClient): HelperClient {
  let running = 0;
  return {
    ...client,
    async call(operation, args, options) {
      const real = operation === "zfs.destroySnapshots" && !Reflect.get(args, "dryRun");
      if (!real) return client.call(operation, args, options);
      const targets: unknown = Reflect.get(args, "targets");
      const target = Array.isArray(targets)
        ? targets.map((one: object) => `${String(Reflect.get(one, "dataset"))}@${String(Reflect.get(one, "name"))}`).join(",")
        : "";
      destroys.push(target);
      running += 1;
      mostAtOnce = Math.max(mostAtOnce, running);
      try {
        if (target === failDestroyOf) throw new HelperError("CommandFailed", `cannot destroy snapshot ${target}: dataset is busy`);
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
  harness.addDataset("tank", "backups");
  harness.addDataset("tank", "backups/photos");
  harness.addDataset("tank", "media");
  createSnapshotService({
    database: harness.database,
    helper: recording(harness.client),
    disks: {
      requirePoolAwake: () => {
        throw new DiskError("asleep", "Only the hook runs here.");
      },
      requirePoolWritable: () => undefined,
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

/** One dataset's own snapshots, oldest first. */
const namesOn = async (dataset: string): Promise<string[]> =>
  (await harness.helper.fakes.zfs.listSnapshots("tank")).filter((one) => one.dataset === dataset).map((one) => one.name);

/** Old automatic snapshots of these days on each dataset, as `dataset@name`. */
function seedOld(datasets: readonly string[], ...dates: string[]): string[] {
  return dates.flatMap((date) => {
    const name = `notlost-auto-${date}T000000Z`;
    const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T00:00:00Z`;
    return datasets.map((dataset) => {
      harness.helper.fakes.zfsHost.addSnapshot({ dataset, name, createdAtEpochSeconds: Date.parse(iso) / 1000, usedBytes: 10 });
      return `${dataset}@${name}`;
    });
  });
}

const ONE_DAY = { days: 1, weeks: 0, months: 0, years: 0 };

describe("the snapshot after a run", () => {
  it("is taken on the dataset holding the destination and those below it, and its dataset and name are stored on the run", async () => {
    const { run } = await harness.runs.start(harness.addJob({ destinationPath: "backups/docs" }), { trigger: "manual" });

    const ended = await harness.ended(run.id);
    expect(ended).toMatchObject({
      status: "succeeded",
      warning: null,
      snapshotName: expect.stringMatching(AUTO_NAME),
      snapshotDataset: "tank/backups",
      plannedSteps: ["queued", "waking", "mounting", "copying", "snapshot", "pruning", "finishing"],
    });
    expect(harness.row(run.id)).toMatchObject({ snapshotName: ended.snapshotName, snapshotDataset: "tank/backups" });
    expect(await namesOn("tank/backups")).toEqual([ended.snapshotName]);
    expect(await namesOn("tank/backups/photos")).toEqual([ended.snapshotName]);
    expect(await namesOn("tank")).toEqual([]);
    expect(await namesOn("tank/media")).toEqual([]);
    expect(harness.audit).toEqual([]);
  });

  it("is taken on the root dataset for a destination in the root's own folders", async () => {
    const { run } = await harness.runs.start(harness.addJob({ destinationPath: "photos" }), { trigger: "manual" });
    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "succeeded", snapshotDataset: "tank" });
  });

  it("is not taken after a dry run, a failed run or a cancelled one", async () => {
    const { run: dry } = await harness.runs.start(harness.addJob(), { trigger: "manual", dryRun: true });
    await expect(harness.ended(dry.id)).resolves.toMatchObject({ status: "succeeded", snapshotName: null, snapshotDataset: null });

    harness.helper.fakes.rsync.failNext({ exitCode: 23, errors: [] });
    const { run: failed } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    await expect(harness.ended(failed.id)).resolves.toMatchObject({ status: "failed", snapshotName: null, snapshotDataset: null });

    harness.holdCopies();
    const { run: cancelled } = await harness.runs.start(harness.addJob(), { trigger: "manual" });
    await harness.copy();
    await harness.runs.cancel(cancelled.id);
    await expect(harness.ended(cancelled.id)).resolves.toMatchObject({ status: "cancelled", snapshotName: null, snapshotDataset: null });

    expect((await harness.helper.fakes.zfs.listSnapshots("tank")).map((one) => one.name)).toEqual([]);
  });

  it("warns when it fails, and then does not prune", async () => {
    const old = seedOld(["tank/backups"], "20200101");
    savePoolRetention(harness.database.db, "pool-d1", ONE_DAY);
    harness.helper.fakes.zfs.failures.failNext("createSnapshot", new ZfsOperationFailed("unknown", "cannot create snapshot: out of space"));
    const { run } = await harness.runs.start(harness.addJob(), { trigger: "manual" });

    await expect(harness.ended(run.id)).resolves.toMatchObject({
      status: "succeeded",
      snapshotName: null,
      snapshotDataset: null,
      warning: { code: "snapshot-failed", message: expect.stringContaining("out of space") },
    });
    expect((await namesOn("tank/backups")).map((name) => `tank/backups@${name}`)).toEqual(old);
    expect(destroys).toEqual([]);
    expect(harness.audit).toEqual([]);
  });

  it("prunes only the target's datasets, one dataset@name at a time, past a failure, with one audit entry and a warning", async () => {
    const old = seedOld(["tank/backups", "tank/backups/photos"], "20200101", "20200102");
    const untouched = seedOld(["tank", "tank/media"], "20200101");
    savePoolRetention(harness.database.db, "pool-d1", ONE_DAY);
    failDestroyOf = old[1];
    const { run } = await harness.runs.start(harness.addJob({ destinationPath: "backups/docs" }), { trigger: "manual" });

    const ended = await harness.ended(run.id);
    expect(ended).toMatchObject({
      status: "succeeded",
      snapshotName: expect.stringMatching(AUTO_NAME),
      snapshotDataset: "tank/backups",
      warning: { code: "prune-failed", message: expect.stringContaining("dataset is busy") },
    });
    expect(destroys).toEqual(old);
    expect(mostAtOnce).toBe(1);
    expect(await namesOn("tank/backups")).toEqual([ended.snapshotName]);
    expect(await namesOn("tank/backups/photos")).toEqual(["notlost-auto-20200101T000000Z", ended.snapshotName]);
    expect([...(await namesOn("tank")), ...(await namesOn("tank/media"))]).toHaveLength(untouched.length);
    expect(harness.audit).toEqual([
      {
        action: "snapshot-prune",
        disk: { id: "d1", name: "Disk d1" },
        pool: { id: "pool-d1", name: "tank" },
        result: "failed",
        detail: expect.stringContaining(`${old[0]}: removed; ${old[1]}: failed: `),
      },
    ]);
    const log = harness.runs.log(run.id, { limit: 1000, errorsOnly: false }).lines.map((line) => line.text);
    expect(log).toContain(`Removed ${old[3]}.`);
    expect(ended.steps.map((step) => step.step)).toEqual(["queued", "waking", "mounting", "copying", "snapshot", "pruning", "finishing"]);
  });

  it("is not taken with automatic snapshots off: nothing is pruned, nothing warns, and the log says why", async () => {
    const old = seedOld(["tank/backups"], "20200101", "20200102");
    savePoolRetention(harness.database.db, "pool-d1", ONE_DAY);
    const jobId = harness.addJob({ destinationPath: "backups/docs", automaticSnapshots: false });
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });

    const ended = await harness.ended(run.id);
    expect(ended).toMatchObject({
      status: "succeeded",
      warning: null,
      notice: false,
      snapshotName: null,
      snapshotDataset: null,
      plannedSteps: ["queued", "waking", "mounting", "copying", "finishing"],
    });
    expect(ended.steps.map((step) => step.step)).toEqual(["queued", "waking", "mounting", "copying", "finishing"]);
    expect((await namesOn("tank/backups")).map((name) => `tank/backups@${name}`)).toEqual(old);
    expect(destroys).toEqual([]);
    expect(harness.audit).toEqual([]);
    expect(harness.runs.log(run.id, { limit: 1000, errorsOnly: false }).lines.map((line) => line.text)).toContain(
      "No snapshot was taken: automatic snapshots are off for this job.",
    );
  });

  it("follows the setting the run left the queue with; a change during it applies from the next run", async () => {
    harness.holdCopies();
    const jobId = harness.addJob({ destinationPath: "backups/docs" });
    const { run: first } = await harness.runs.start(jobId, { trigger: "manual" });
    const firstCopy = await harness.copy(0);
    updateSyncJob(harness.database.db, jobId, { job: { automaticSnapshots: false } });
    firstCopy.finish();
    await expect(harness.ended(first.id)).resolves.toMatchObject({ snapshotName: expect.stringMatching(AUTO_NAME) });

    const { run: second } = await harness.runs.start(jobId, { trigger: "manual" });
    const secondCopy = await harness.copy(1);
    updateSyncJob(harness.database.db, jobId, { job: { automaticSnapshots: true } });
    secondCopy.finish();
    await expect(harness.ended(second.id)).resolves.toMatchObject({ status: "succeeded", snapshotName: null, warning: null });
  });
});
