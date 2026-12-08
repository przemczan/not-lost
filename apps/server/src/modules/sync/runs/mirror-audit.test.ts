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

const gone = Object.fromEntries(Array.from({ length: 150 }, (_, index) => [`old/${String(index).padStart(3, "0")}.jpg`, 1]));

describe("the mirror-delete audit entry", () => {
  it("records a mirror run's deletions with the count and the first 100 paths", async () => {
    harness.shareFiles({ "keep.jpg": 1 });
    harness.destinationFiles("tank", "backups/photos", { "keep.jpg": 1, ...gone });
    const jobId = harness.addJob({ name: "Photos", mirror: true, destinationPath: "backups/photos" });
    const { run } = await harness.runs.start(jobId, { trigger: "manual" });

    await expect(harness.ended(run.id)).resolves.toMatchObject({ status: "succeeded", filesDeleted: 150 });
    expect(harness.audit).toHaveLength(1);
    const [entry] = harness.audit;
    expect(entry).toMatchObject({
      action: "mirror-delete",
      pool: { id: "pool-d1", name: "tank" },
      disk: { id: "d1", name: "Disk d1" },
      result: "succeeded",
    });
    const paths = Object.keys(gone).slice(0, 100).join(", ");
    expect(entry?.detail).toBe(`Run ${run.id} of job "Photos" deleted 150 files: ${paths}, and 50 more.`);
  });

  it("records nothing for a dry run or a run without mirror", async () => {
    harness.destinationFiles("tank", "backups/photos", gone);
    const { run: dry } = await harness.runs.start(harness.addJob({ mirror: true, destinationPath: "backups/photos" }), {
      trigger: "manual",
      dryRun: true,
    });
    await expect(harness.ended(dry.id)).resolves.toMatchObject({ status: "succeeded", filesDeleted: 150 });

    const { run } = await harness.runs.start(harness.addJob({ mirror: false, destinationPath: "backups/photos" }), { trigger: "manual" });
    await harness.ended(run.id);
    expect(harness.audit).toEqual([]);
  });
});
