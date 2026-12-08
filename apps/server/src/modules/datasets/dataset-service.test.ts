import { insertSyncJob, insertSyncRun, listDatasetRetention, listSyncJobs, saveDatasetRetention } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import { DiskHarness, type KnownDisk } from "../disks/test-kit.ts";
import { createDatasetService } from "./dataset-service.ts";
import type { DatasetService } from "./types.ts";

const NOW = "2026-12-08T10:00:00.000Z";
const CONFIRMATION = { id: "8b0f6c1e-2f0a-4c55-9a3e-0d1c2b3a4f5e", typed: "x" };
const policy = { days: 1, weeks: 0, months: 0, years: 0 };

let h: DiskHarness;
let service: DatasetService | undefined;

/** Created at first use, so the disks a test adds first are there for the disk service's first pass. */
function datasets(): DatasetService {
  service ??= createDatasetService({
    database: h.database,
    helper: h.client,
    disks: h.disks,
    audit: { record: (entry) => void h.audit.push(entry) },
    clock: () => new Date(),
  });
  return service;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  h = new DiskHarness();
  service = undefined;
});

afterEach(() => {
  h.disks.close();
  vi.useRealTimers();
});

/** An imported Pool `tank` with `docs`, `docs/a`, `docs/a/b`, `docs-old` and the zvol `vm`, on a Disk labelled Photos. */
async function tank(): Promise<KnownDisk> {
  const disk = h.add({
    poolName: "tank",
    label: "Photos",
    imported: true,
    datasets: [
      { name: "docs", usedBytes: 1_200_000_000_000 },
      { name: "docs/a" },
      { name: "docs/a/b" },
      { name: "docs-old" },
      { name: "vm", type: "zvol" },
    ],
  });
  await h.disks.ready;
  return disk;
}

const names = async (): Promise<string[]> => (await h.zfsHost.fileSystem.listDatasets("tank")).map((dataset) => dataset.name);
const paths = (disk: KnownDisk): string[] => listDatasetRetention(h.database.db, disk.poolId).map((row) => row.datasetPath);

function seedRetention(disk: KnownDisk): void {
  for (const path of ["docs", "docs/a", "docs/a/b", "docs-old"]) saveDatasetRetention(h.database.db, disk.poolId, path, policy, NOW);
}

/** A job of the Pool into `destinationPath`, with a run of it in `status`, when given. */
function seedJob(disk: KnownDisk, id: string, destinationPath: string, status?: "queued" | "running"): void {
  insertSyncJob(h.database.db, {
    share: { id: `share-${id}`, address: "//nas/a", username: "me", encryptedPassword: "x", createdAt: NOW, updatedAt: NOW },
    job: {
      id,
      name: `Job ${id}`,
      shareId: `share-${id}`,
      sourceSubpath: "",
      poolId: disk.poolId,
      destinationPath,
      mirror: false,
      excludes: [],
      createdAt: NOW,
      updatedAt: NOW,
    },
  });
  if (status === undefined) return;
  insertSyncRun(h.database.db, {
    id: `run-${id}`,
    jobId: id,
    jobName: `Job ${id}`,
    poolId: disk.poolId,
    poolName: "tank",
    diskLabel: "Photos",
    trigger: "manual",
    status,
    queuedAt: NOW,
    ...(status === "running" ? { startedAt: NOW } : {}),
  });
  h.disks.leases.acquireRun(disk.poolId, { runId: `run-${id}`, keepAwake: false });
}

describe("creating a dataset", () => {
  it("creates it on the Pool's queue, with every property inherited, during a run and a browse", async () => {
    const disk = await tank();
    seedJob(disk, "j1", "docs/x", "running");
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: () => undefined });

    await datasets().create(disk.poolId, { name: "tank/docs/new" });

    expect(await names()).toContain("tank/docs/new");
    expect(h.client.callsTo("dataset.create")).toEqual([`dataset.create {"dataset":"tank/docs/new"}`]);
    expect(h.audit).toEqual([]);
  });

  it("is refused for a name taken, a name outside the Pool, an unknown Pool and a sleeping one", async () => {
    const disk = await tank();
    const asleep = h.add({ poolName: "sleepy" });
    await h.disks.ready;

    await expect(datasets().create(disk.poolId, { name: "tank/docs" })).rejects.toMatchObject({ code: "zfs-failed" });
    h.client.failNext("dataset.create", new HelperError("NotAllowed", "tank/docs already exists.", { reason: "name-taken" }));
    await expect(datasets().create(disk.poolId, { name: "tank/docs" })).rejects.toMatchObject({ code: "name-taken" });
    h.client.failNext(
      "dataset.create",
      new HelperError("NotAllowed", "A folder with files is already there.", { reason: "folder-not-empty" }),
    );
    await expect(datasets().create(disk.poolId, { name: "tank/new" })).rejects.toMatchObject({ code: "folder-not-empty" });
    h.client.failNext("dataset.create", new HelperError("Busy", "Pool tank is in use."));
    await expect(datasets().create(disk.poolId, { name: "tank/new" })).rejects.toMatchObject({ code: "busy" });
    h.client.failNext("dataset.create", new HelperError("InvalidArguments", "tank is a pool's name."));
    await expect(datasets().create(disk.poolId, { name: "tank" })).rejects.toMatchObject({ code: "invalid-name" });
    await expect(datasets().create(disk.poolId, { name: "other/new" })).rejects.toMatchObject({ code: "invalid-name" });
    await expect(datasets().create("nope", { name: "tank/new" })).rejects.toMatchObject({ code: "not-found" });
    await expect(datasets().create(asleep.poolId, { name: "sleepy/new" })).rejects.toMatchObject({ code: "asleep" });
    h.client.setUnavailable(true);
    await expect(datasets().create(disk.poolId, { name: "tank/new" })).rejects.toMatchObject({ code: "helper-unavailable" });
  });
});

describe("renaming a dataset", () => {
  it("moves it with its children, and moves their retention, leaving a sibling that starts the same and the sync jobs", async () => {
    const disk = await tank();
    seedRetention(disk);
    saveDatasetRetention(h.database.db, disk.poolId, "papers/a", policy, NOW);
    seedJob(disk, "j1", "docs/a");

    await datasets().rename(disk.poolId, { dataset: "tank/docs", newName: "tank/papers" });

    expect(await names()).toEqual(["tank", "tank/docs-old", "tank/papers", "tank/papers/a", "tank/papers/a/b", "tank/vm"]);
    expect(paths(disk)).toEqual(["docs-old", "papers", "papers/a", "papers/a/b"]);
    expect(listSyncJobs(h.database.db, { poolId: disk.poolId }).map(({ job }) => job.destinationPath)).toEqual(["docs/a"]);
    expect(h.audit).toEqual([]);
  });

  it("renames a zvol as a dataset, moving its retention, with nothing to mount", async () => {
    const disk = await tank();
    seedRetention(disk);
    saveDatasetRetention(h.database.db, disk.poolId, "vm", policy, NOW);

    await datasets().rename(disk.poolId, { dataset: "tank/vm", newName: "tank/docs/vm" });

    expect(h.client.callsTo("dataset.rename")).toEqual([`dataset.rename {"dataset":"tank/vm","newName":"tank/docs/vm"}`]);
    expect(h.client.callsTo("dataset.mount")).toEqual([]);
    expect((await h.zfsHost.fileSystem.listDatasets("tank")).find((row) => row.name === "tank/docs/vm")).toMatchObject({ type: "zvol" });
    expect(paths(disk)).toEqual(["docs", "docs-old", "docs/a", "docs/a/b", "docs/vm"]);
    expect(h.audit).toEqual([]);
  });

  it("keeps the retention when the host refuses", async () => {
    const disk = await tank();
    seedRetention(disk);
    h.client.failNext("dataset.rename", new HelperError("CommandFailed", "cannot rename: dataset is busy"));

    await expect(datasets().rename(disk.poolId, { dataset: "tank/docs", newName: "tank/papers" })).rejects.toMatchObject({
      code: "zfs-failed",
      message: "cannot rename: dataset is busy",
    });
    expect(paths(disk)).toEqual(["docs", "docs-old", "docs/a", "docs/a/b"]);
  });

  it("is refused while a run copies into the Pool, never for a queued one, which is left alone", async () => {
    const disk = await tank();
    seedJob(disk, "j1", "docs/x", "queued");

    await datasets().rename(disk.poolId, { dataset: "tank/docs", newName: "tank/papers" });
    expect(h.disks.getPool(disk.poolId)?.leases.filter((lease) => lease.kind === "run")).toHaveLength(1);

    seedJob(disk, "j2", "docs/y", "running");
    await expect(datasets().rename(disk.poolId, { dataset: "tank/papers", newName: "tank/docs" })).rejects.toMatchObject({
      code: "run-active",
    });
    expect(h.client.callsTo("dataset.rename")).toHaveLength(1);
  });

  it("is refused while the Pool is browsed, unless asked to end browsing, which ends it first and keeps the Pool awake", async () => {
    const disk = await tank();
    const ended: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => void ended.push(reason) });

    await expect(datasets().rename(disk.poolId, { dataset: "tank/docs", newName: "tank/papers" })).rejects.toMatchObject({
      code: "browse-open",
    });
    expect(ended).toEqual([]);

    await datasets().rename(disk.poolId, { dataset: "tank/docs", newName: "tank/papers", endBrowsing: true });
    expect(ended).toEqual(["sleep"]);
    expect(await names()).toContain("tank/papers");
    expect(h.disks.getPool(disk.poolId)?.leases.map((lease) => lease.kind)).toContain("hand");
    expect(h.disks.state(disk.id).power).toBe("awake");
  });

  it("is refused while the Pool is asleep", async () => {
    const asleep = h.add({ poolName: "sleepy", datasets: [{ name: "docs" }] });
    await h.disks.ready;

    await expect(datasets().rename(asleep.poolId, { dataset: "sleepy/docs", newName: "sleepy/papers" })).rejects.toMatchObject({
      code: "asleep",
    });
    expect(h.client.callsTo("dataset.rename")).toEqual([]);
  });

  it("runs on the Pool's queue, behind a scrub started first", async () => {
    const disk = await tank();
    const release = h.client.hold("pool.scrub");
    const scrub = h.disks.scrubPool(disk.poolId, "start");
    const rename = datasets().rename(disk.poolId, { dataset: "tank/docs", newName: "tank/papers" });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.client.callsTo("dataset.rename")).toEqual([]);

    release();
    await scrub;
    await rename;
    expect(h.client.callsTo("dataset.rename")).toHaveLength(1);
  });
});

describe("destroying a dataset", () => {
  it("destroys it, deletes its and its children's retention, and writes the audit entry", async () => {
    const disk = await tank();
    seedRetention(disk);
    h.zfsHost.addSnapshot({ dataset: "tank/docs/a", name: "s1", usedBytes: 0 });
    seedJob(disk, "j1", "docs/a", "queued");

    await datasets().destroy(disk.poolId, { dataset: "tank/docs", confirmation: CONFIRMATION });

    expect(await names()).toEqual(["tank", "tank/docs-old", "tank/vm"]);
    expect(paths(disk)).toEqual(["docs-old"]);
    expect(listSyncJobs(h.database.db, { poolId: disk.poolId })).toHaveLength(1);
    expect(h.client.callsTo("dataset.destroy")).toEqual([
      `dataset.destroy ${JSON.stringify({ dataset: "tank/docs", confirmation: CONFIRMATION })}`,
    ]);
    expect(h.audit).toEqual([
      {
        action: "dataset-destroy",
        disk: { id: disk.id, name: "Photos" },
        pool: { id: disk.poolId, name: "tank" },
        result: "succeeded",
        detail: `Destroyed tank/docs on pool tank (Photos): 3 datasets, 0 zvols, 1 snapshot, 1.2 TB freed. Confirmation ${CONFIRMATION.id}.`,
      },
    ]);
  });

  it("writes a failed entry and keeps the retention when the host's command fails", async () => {
    const disk = await tank();
    seedRetention(disk);
    h.zfsHost.addSnapshot({ dataset: "tank/docs/a", name: "s1", usedBytes: 0, holds: ["notlost"] });

    await expect(datasets().destroy(disk.poolId, { dataset: "tank/docs", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "zfs-failed",
      message: "cannot destroy snapshot tank/docs/a@s1: dataset is busy",
    });

    expect(paths(disk)).toEqual(["docs", "docs-old", "docs/a", "docs/a/b"]);
    expect(h.audit).toEqual([
      expect.objectContaining({
        action: "dataset-destroy",
        pool: { id: disk.poolId, name: "tank" },
        result: "failed",
        detail:
          "Destroying tank/docs on pool tank (Photos) failed: cannot destroy snapshot tank/docs/a@s1: dataset is busy " +
          `It was to take 3 datasets, 0 zvols, 1 snapshot. Confirmation ${CONFIRMATION.id}.`,
      }),
    ]);
  });

  it("writes a failed entry when the command failed or timed out in the helper", async () => {
    const disk = await tank();
    h.client.failNext("dataset.destroy", new HelperError("TimedOut", "zfs destroy took too long."));
    await expect(datasets().destroy(disk.poolId, { dataset: "tank/docs", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "zfs-failed",
    });
    h.client.failNext("dataset.destroy", new HelperError("CommandFailed", "cannot destroy: out of memory"));
    await expect(datasets().destroy(disk.poolId, { dataset: "tank/docs", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "zfs-failed",
    });

    expect(h.audit.map((entry) => [entry.result, entry.detail])).toEqual([
      ["failed", `Destroying tank/docs on pool tank (Photos) failed: zfs destroy took too long. Confirmation ${CONFIRMATION.id}.`],
      ["failed", `Destroying tank/docs on pool tank (Photos) failed: cannot destroy: out of memory Confirmation ${CONFIRMATION.id}.`],
    ]);
  });

  it("writes no entry for a refusal before any command", async () => {
    const disk = await tank();
    seedRetention(disk);
    for (const [code, reason] of [
      ["NotAllowed", "confirmation-mismatch"],
      ["NotAllowed", "confirmation-expired"],
      ["NotAllowed", "root-dataset"],
      ["NotAllowed", "target-in-use"],
    ] as const) {
      h.client.failNext("dataset.destroy", new HelperError(code, "Refused.", { reason }));
      await expect(datasets().destroy(disk.poolId, { dataset: "tank/docs", confirmation: CONFIRMATION })).rejects.toMatchObject({
        code: reason,
      });
    }
    h.client.failNext("dataset.destroy", new HelperError("NotFound", "Dataset tank/docs does not exist."));
    await expect(datasets().destroy(disk.poolId, { dataset: "tank/docs", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "not-found",
    });
    h.client.failNext("dataset.destroy", new HelperError("Busy", "Pool tank is in use."));
    await expect(datasets().destroy(disk.poolId, { dataset: "tank/docs", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "busy",
    });
    await expect(datasets().destroy(disk.poolId, { dataset: "else/docs", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "invalid-name",
    });
    seedJob(disk, "j1", "docs/x", "running");
    await expect(datasets().destroy(disk.poolId, { dataset: "tank/docs", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "run-active",
    });

    expect(h.audit).toEqual([]);
    expect(await names()).toContain("tank/docs");
    expect(paths(disk)).toEqual(["docs", "docs-old", "docs/a", "docs/a/b"]);
  });

  it("is refused while the Pool is browsed, unless asked to end browsing", async () => {
    const disk = await tank();
    const ended: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => void ended.push(reason) });

    await expect(datasets().destroy(disk.poolId, { dataset: "tank/docs-old", confirmation: CONFIRMATION })).rejects.toMatchObject({
      code: "browse-open",
    });
    await datasets().destroy(disk.poolId, { dataset: "tank/docs-old", confirmation: CONFIRMATION, endBrowsing: true });

    expect(ended).toEqual(["sleep"]);
    expect(await names()).not.toContain("tank/docs-old");
    expect(h.audit.map((entry) => entry.result)).toEqual(["succeeded"]);
  });
});

describe("reading a dataset's properties", () => {
  it("answers its type, its properties, the algorithms offered and the jobs copying into it or below it", async () => {
    const disk = await tank();
    seedJob(disk, "j1", "docs/a/x");
    seedJob(disk, "j2", "docs-old");

    const answer = await datasets().getProperties(disk.poolId, "tank/docs");

    expect(answer).toMatchObject({
      type: "filesystem",
      properties: {
        compression: { value: "off", source: "default", inheritedFrom: null },
        quotaBytes: { value: null },
        mountpoint: { value: "/tank/docs" },
        accessTime: { value: true },
      },
      jobsCopyingInto: [{ id: "j1", name: "Job j1" }],
    });
    expect(answer.compressionAlgorithms).toContain("lz4");
    expect(await datasets().getProperties(disk.poolId, "tank/vm")).toMatchObject({ type: "zvol", jobsCopyingInto: [] });
    expect(Object.keys((await datasets().getProperties(disk.poolId, "tank/vm")).properties).toSorted()).toEqual([
      "compression",
      "readOnly",
    ]);
  });

  it("runs on the Pool's queue, during a run and a browse", async () => {
    const disk = await tank();
    seedJob(disk, "j1", "docs/x", "running");
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: () => undefined });
    const release = h.client.hold("pool.scrub");
    const scrub = h.disks.scrubPool(disk.poolId, "start");
    const read = datasets().getProperties(disk.poolId, "tank/docs");
    await vi.advanceTimersByTimeAsync(0);
    expect(h.client.callsTo("dataset.getProperties")).toEqual([]);

    release();
    await scrub;
    await read;
    expect(h.client.callsTo("dataset.getProperties")).toHaveLength(1);
  });

  it("is refused for a dataset not in the Pool, an unknown Pool and a sleeping one", async () => {
    const disk = await tank();
    const asleep = h.add({ poolName: "sleepy", datasets: [{ name: "docs" }] });
    await h.disks.ready;

    await expect(datasets().getProperties(disk.poolId, "tank/nope")).rejects.toMatchObject({ code: "not-found" });
    await expect(datasets().getProperties(disk.poolId, "sleepy/docs")).rejects.toMatchObject({ code: "not-found" });
    await expect(datasets().getProperties("nope", "tank/docs")).rejects.toMatchObject({ code: "not-found" });
    await expect(datasets().getProperties(asleep.poolId, "sleepy/docs")).rejects.toMatchObject({ code: "asleep" });
    expect(h.client.callsTo("dataset.getProperties")).toEqual([]);
  });
});

describe("changing a dataset's properties", () => {
  it("sends only the changes and answers the properties read again, with no audit entry", async () => {
    const disk = await tank();

    const answer = await datasets().setProperties(disk.poolId, {
      dataset: "tank/docs",
      changes: { compression: "lz4", quotaBytes: 5_000_000_000 },
    });

    expect(h.client.callsTo("dataset.setProperties")).toEqual([
      `dataset.setProperties {"dataset":"tank/docs","changes":{"compression":"lz4","quotaBytes":5000000000}}`,
    ]);
    expect(answer).toMatchObject({
      type: "filesystem",
      properties: { compression: { value: "lz4", source: "local" }, quotaBytes: { value: 5_000_000_000, source: "local" } },
    });
    expect(h.client.callsTo("dataset.getProperties")).toHaveLength(1);
    expect((await datasets().getProperties(disk.poolId, "tank/docs/a")).properties.compression).toMatchObject({
      value: "lz4",
      source: "inherited",
      inheritedFrom: "tank/docs",
    });
    await datasets().setProperties(disk.poolId, { dataset: "tank/docs", changes: { compression: "inherit" } });
    expect((await datasets().getProperties(disk.poolId, "tank/docs")).properties.compression.source).toBe("default");
    expect(h.audit).toEqual([]);
  });

  it("changes compression, quota, reservation and access time during a run and while the Pool is browsed", async () => {
    const disk = await tank();
    seedJob(disk, "j1", "docs/x", "running");
    const ended: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => void ended.push(reason) });

    const answer = await datasets().setProperties(disk.poolId, {
      dataset: "tank/docs",
      changes: { compression: "zstd", quotaBytes: null, reservationBytes: 1_000_000, accessTime: false },
    });

    expect(answer.properties).toMatchObject({
      compression: { value: "zstd" },
      reservationBytes: { value: 1_000_000 },
      accessTime: { value: false },
    });
    expect(ended).toEqual([]);
  });

  it("refuses a mountpoint or read-only change while a run copies into the Pool, never for a queued run", async () => {
    const disk = await tank();
    seedJob(disk, "j1", "docs/x", "queued");
    await datasets().setProperties(disk.poolId, { dataset: "tank/docs", changes: { readOnly: true } });

    seedJob(disk, "j2", "docs/y", "running");
    await expect(datasets().setProperties(disk.poolId, { dataset: "tank/docs", changes: { readOnly: false } })).rejects.toMatchObject({
      code: "run-active",
    });
    await expect(
      datasets().setProperties(disk.poolId, { dataset: "tank/docs", changes: { mountpoint: "/srv/docs" }, endBrowsing: true }),
    ).rejects.toMatchObject({ code: "run-active" });
    expect(h.client.callsTo("dataset.setProperties")).toHaveLength(1);
  });

  it("refuses a mountpoint change while the Pool is browsed, unless asked to end browsing; read-only isn't refused", async () => {
    const disk = await tank();
    const ended: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => void ended.push(reason) });

    await datasets().setProperties(disk.poolId, { dataset: "tank/docs", changes: { readOnly: true } });
    await expect(
      datasets().setProperties(disk.poolId, { dataset: "tank/docs", changes: { mountpoint: "/srv/docs" } }),
    ).rejects.toMatchObject({
      code: "browse-open",
    });
    expect(ended).toEqual([]);

    const answer = await datasets().setProperties(disk.poolId, {
      dataset: "tank/docs",
      changes: { mountpoint: "/srv/docs" },
      endBrowsing: true,
    });
    expect(ended).toEqual(["sleep"]);
    expect(answer.properties.mountpoint).toMatchObject({ value: "/srv/docs", source: "local" });
    expect(h.disks.getPool(disk.poolId)?.leases.map((lease) => lease.kind)).toContain("hand");
  });

  it("leaves the sync jobs and the retention policies as they are when the mountpoint moves, answering where the jobs copy now", async () => {
    const disk = await tank();
    seedRetention(disk);
    seedJob(disk, "j1", "docs/a");
    expect((await datasets().getProperties(disk.poolId, "tank/docs")).jobsCopyingInto).toEqual([{ id: "j1", name: "Job j1" }]);

    const answer = await datasets().setProperties(disk.poolId, { dataset: "tank/docs", changes: { mountpoint: "/srv/docs" } });

    // The job's folder is `/tank/docs/a`, which `tank/docs` no longer holds.
    expect(answer.jobsCopyingInto).toEqual([]);
    expect(listSyncJobs(h.database.db, { poolId: disk.poolId }).map(({ job }) => job.destinationPath)).toEqual(["docs/a"]);
    expect(paths(disk)).toEqual(["docs", "docs-old", "docs/a", "docs/a/b"]);
  });

  it("maps the helper's refusals, with the property they are about", async () => {
    const disk = await tank();
    const asleep = h.add({ poolName: "sleepy", datasets: [{ name: "docs" }] });
    await h.disks.ready;

    await expect(datasets().setProperties(disk.poolId, { dataset: "tank/vm", changes: { quotaBytes: 1000 } })).rejects.toMatchObject({
      code: "property-not-applicable",
      property: "quotaBytes",
    });
    for (const [reason, property] of [
      ["root-mountpoint", "mountpoint"],
      ["mountpoint-not-allowed", "mountpoint"],
      ["property-not-applicable", "compression"],
      ["folder-not-empty", "mountpoint"],
      ["target-in-use", undefined],
    ] as const) {
      h.client.failNext(
        "dataset.setProperties",
        new HelperError("NotAllowed", "Refused.", { reason, ...(property === undefined ? {} : { property }) }),
      );
      const refusal = await datasets()
        .setProperties(disk.poolId, { dataset: "tank/docs", changes: { compression: "lz4" } })
        .catch((error: unknown) => error);
      expect(refusal).toMatchObject({ code: reason, property });
    }
    h.client.failNext(
      "dataset.setProperties",
      new HelperError("CommandFailed", "cannot set property: out of space", { property: "reservationBytes" }),
    );
    await expect(datasets().setProperties(disk.poolId, { dataset: "tank/docs", changes: { reservationBytes: 1 } })).rejects.toMatchObject({
      code: "zfs-failed",
      property: "reservationBytes",
      message: "cannot set property: out of space",
    });
    h.client.failNext("dataset.setProperties", new HelperError("Busy", "Pool tank is in use."));
    await expect(datasets().setProperties(disk.poolId, { dataset: "tank/docs", changes: { readOnly: true } })).rejects.toMatchObject({
      code: "busy",
    });
    await expect(datasets().setProperties(disk.poolId, { dataset: "tank/nope", changes: { readOnly: true } })).rejects.toMatchObject({
      code: "not-found",
    });
    await expect(datasets().setProperties(asleep.poolId, { dataset: "sleepy/docs", changes: { readOnly: true } })).rejects.toMatchObject({
      code: "asleep",
    });
  });
});

describe("creating a dataset with properties", () => {
  it("passes them on to the helper", async () => {
    const disk = await tank();

    await datasets().create(disk.poolId, { name: "tank/docs/new", properties: { compression: "lz4", quotaBytes: 1000 } });

    expect(h.client.callsTo("dataset.create")).toEqual([
      `dataset.create {"dataset":"tank/docs/new","properties":{"compression":"lz4","quotaBytes":1000}}`,
    ]);
    expect((await datasets().getProperties(disk.poolId, "tank/docs/new")).properties).toMatchObject({
      compression: { value: "lz4", source: "local" },
      quotaBytes: { value: 1000, source: "local" },
    });
  });
});

describe("a Pool open read-only", () => {
  it("refuses every dataset change with read-only before any host command, and still reads properties", async () => {
    const disk = h.add({ poolName: "tank", imported: true, readOnly: true, datasets: [{ name: "docs" }] });
    await h.disks.ready;
    const readOnly = { code: "read-only", message: "Pool tank is open read-only." };

    await expect(datasets().create(disk.poolId, { name: "tank/new" })).rejects.toMatchObject(readOnly);
    await expect(datasets().rename(disk.poolId, { dataset: "tank/docs", newName: "tank/papers" })).rejects.toMatchObject(readOnly);
    await expect(datasets().destroy(disk.poolId, { dataset: "tank/docs", confirmation: CONFIRMATION })).rejects.toMatchObject(readOnly);
    await expect(datasets().setProperties(disk.poolId, { dataset: "tank/docs", changes: { compression: "lz4" } })).rejects.toMatchObject(
      readOnly,
    );
    expect(h.client.calls.filter((call) => /^dataset\.(create|rename|destroy|setProperties) /.test(call))).toEqual([]);
    await expect(datasets().getProperties(disk.poolId, "tank/docs")).resolves.toMatchObject({ type: "filesystem" });
  });

  it("answers read-only when the helper finds the pool open read-only", async () => {
    const disk = await tank();
    h.client.failNext("dataset.create", new HelperError("NotAllowed", "Pool tank is read-only.", { reason: "pool-read-only" }));

    await expect(datasets().create(disk.poolId, { name: "tank/new" })).rejects.toMatchObject({ code: "read-only" });
  });
});
