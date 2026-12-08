import { DEFAULT_RETENTION, type RetentionPolicy } from "@notlost/contracts";
import { insertSyncJob, insertSyncRun, saveDatasetRetention } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import type { KnownDisk } from "../disks/test-kit.ts";
import { SnapshotHarness } from "./test-kit.ts";

const NOW = "2026-03-10T12:00:00.000Z";
const TEN_MINUTES = 10 * 60_000;

let s: SnapshotHarness;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  s = new SnapshotHarness();
});

afterEach(() => {
  s.close();
  vi.useRealTimers();
});

const tick = async (milliseconds: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(milliseconds);
};

const policy = (days: number, weeks = 0, months = 0, years = 0): RetentionPolicy => ({ days, weeks, months, years });

/** An awake disk with `data`, `data/child` below it, `database` beside it and the zvol `vol`. */
async function nestedDisk(): Promise<KnownDisk> {
  return s.awakeDisk({ datasets: [{ name: "data" }, { name: "data/child" }, { name: "database" }, { name: "vol", type: "zvol" }] });
}

/** Automatic snapshots of these UTC days at noon, such as `20260308`. */
const autos = (...days: string[]) =>
  days.map((day) => ({
    name: `notlost-auto-${day}T120000Z`,
    createdAt: `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}T12:00:00Z`,
    usedBytes: 1,
  }));

describe("the snapshot list", () => {
  it("groups the whole disk's snapshots by name, with datasets, sums, kinds, protection, viewing and actions, newest first", async () => {
    const disk = await s.awakeDisk();
    s.seed(
      disk.poolName,
      { name: "notlost-auto-20260304T120000Z", createdAt: "2026-03-04T12:00:00Z", usedBytes: 1 },
      { name: "notlost-auto-20260305T120000Z", createdAt: "2026-03-05T12:00:00Z", holds: ["zrepl"] },
      { name: "autosnap_2026-03-06_daily", createdAt: "2026-03-06T12:00:00Z", holds: ["zrepl"] },
      { name: "notlost-auto-2026", createdAt: "2026-03-07T12:00:00Z" },
      { name: "notlost-auto-20260308T120000Z", createdAt: "2026-03-08T12:00:00Z", usedBytes: 10 },
      {
        name: "notlost-manual-20260309T120000Z",
        createdAt: "2026-03-09T12:00:00Z",
        usedBytes: 5,
        label: "Before upgrade",
        holds: ["notlost", "backup-tool"],
      },
    );
    const stop = s.snapshots.registerViewedProvider((poolId) =>
      poolId === disk.poolId ? new Set([`${disk.poolName}/data@notlost-auto-20260304T120000Z`]) : new Set<string>(),
    );

    const list = await s.snapshots.list(disk.poolId, {});

    expect(list.scope).toEqual({ dataset: null });
    expect(
      list.snapshots.map(({ name, kind, protection, beingViewed, actions }) => ({ name, kind, protection, beingViewed, actions })),
    ).toEqual([
      { name: "notlost-manual-20260309T120000Z", kind: "manual", protection: "protected", beingViewed: false, actions: ["unprotect"] },
      { name: "notlost-auto-20260308T120000Z", kind: "automatic", protection: "none", beingViewed: false, actions: ["protect", "remove"] },
      { name: "notlost-auto-2026", kind: "other", protection: "none", beingViewed: false, actions: ["protect", "remove"] },
      { name: "autosnap_2026-03-06_daily", kind: "other", protection: "other-tag", beingViewed: false, actions: [] },
      { name: "notlost-auto-20260305T120000Z", kind: "automatic", protection: "other-tag", beingViewed: false, actions: [] },
      { name: "notlost-auto-20260304T120000Z", kind: "automatic", protection: "none", beingViewed: true, actions: ["protect"] },
    ]);
    expect(list.snapshots[0]).toMatchObject({
      datasets: [disk.poolName, `${disk.poolName}/data`],
      label: "Before upgrade",
      createdAt: "2026-03-09T12:00:00.000Z",
      usedBytes: 10,
      referencedBytes: 10,
    });
    expect(list.snapshots[1]).toMatchObject({ label: null, usedBytes: 20 });
    // Only the held ones are asked for their holds, each `dataset@name` once.
    expect(s.h.client.callsTo("zfs.listHolds")).toHaveLength(6);

    stop();
    const after = await s.snapshots.list(disk.poolId, {});
    expect(after.snapshots.at(-1)).toMatchObject({ beingViewed: false, actions: ["protect", "remove"] });
  });

  it("is partly protected when only some datasets hold NotLost's tag, with the earliest creation and the shallowest label", async () => {
    const disk = await nestedDisk();
    const name = "notlost-auto-20260301T000000Z";
    s.seedOn([`${disk.poolName}/data/child`], { name, createdAt: "2026-03-01T00:00:00Z", label: "child", holds: ["notlost"] });
    s.seedOn([`${disk.poolName}/data`], { name, createdAt: "2026-03-01T00:00:05Z", label: "data" });

    const [row] = (await s.snapshots.list(disk.poolId, {})).snapshots;

    expect(row).toMatchObject({
      datasets: [`${disk.poolName}/data`, `${disk.poolName}/data/child`],
      label: "data",
      createdAt: "2026-03-01T00:00:00.000Z",
      protection: "partly-protected",
      actions: ["protect", "unprotect"],
    });
    const [childRow] = (await s.snapshots.list(disk.poolId, { dataset: `${disk.poolName}/data/child` })).snapshots;
    expect(childRow).toMatchObject({ datasets: [`${disk.poolName}/data/child`], label: "child", protection: "protected" });
  });

  it("lists only a dataset's own snapshots in its scope, by its exact name", async () => {
    const disk = await nestedDisk();
    const pool = disk.poolName;
    s.seedOn([`${pool}/data`], { name: "on-data", createdAt: "2026-03-01T00:00:00Z" });
    s.seedOn([`${pool}/data/child`], { name: "on-child", createdAt: "2026-03-02T00:00:00Z" });
    s.seedOn([`${pool}/database`], { name: "on-database", createdAt: "2026-03-03T00:00:00Z" });
    s.seedOn([`${pool}/data`, `${pool}/data/child`], { name: "notlost-auto-20260304T000000Z", createdAt: "2026-03-04T00:00:00Z" });

    const scoped = await s.snapshots.list(disk.poolId, { dataset: `${pool}/data` });
    expect(scoped.scope).toEqual({ dataset: `${pool}/data` });
    expect(scoped.snapshots.map(({ name, datasets }) => ({ name, datasets }))).toEqual([
      { name: "notlost-auto-20260304T000000Z", datasets: [`${pool}/data`] },
      { name: "on-data", datasets: [`${pool}/data`] },
    ]);
    const whole = await s.snapshots.list(disk.poolId, {});
    expect(whole.snapshots.find((row) => row.name === "notlost-auto-20260304T000000Z")?.datasets).toEqual([
      `${pool}/data`,
      `${pool}/data/child`,
    ]);
    expect(whole.snapshots).toHaveLength(4);
    await expect(s.snapshots.list(disk.poolId, { dataset: `${pool}/dat` })).rejects.toMatchObject({ code: "dataset-not-found" });
  });

  it("refuses an unknown disk, a sleeping one and an unplugged one", async () => {
    const asleep = s.h.add();
    const unplugged = s.h.add({ plugged: false });
    await s.h.disks.ready;

    await expect(s.snapshots.list("nope", {})).rejects.toMatchObject({ code: "not-found" });
    await expect(s.snapshots.list(asleep.poolId, {})).rejects.toMatchObject({ code: "asleep" });
    await expect(s.snapshots.list(unplugged.poolId, {})).rejects.toMatchObject({ code: "asleep" });
    await expect(s.snapshots.listDatasets(asleep.poolId)).rejects.toMatchObject({ code: "asleep" });
    expect(s.h.client.callsTo("zfs.listSnapshots")).toEqual([]);
  });
});

describe("the dataset list", () => {
  it("lists the pool's datasets in zfs list order, with their snapshots, retention and the jobs that last targeted them", async () => {
    const disk = await s.awakeDisk({
      datasets: [
        { name: "data" },
        { name: "data/child" },
        { name: "data/off", canMount: "off" },
        { name: "secret", encrypted: true },
        { name: "vol", type: "zvol" },
      ],
    });
    const pool = disk.poolName;
    s.seedOn([`${pool}/data`], ...autos("20260308", "20260309"));
    s.seedOn([`${pool}/data/child`], ...autos("20260309"));
    s.snapshots.retention.save(disk.poolId, policy(3, 0, 0, 1), { confirmLowering: true });
    await s.snapshots.retention.saveDataset(disk.poolId, `${pool}/data`, policy(10, 0, 0, 1), {});
    const now = new Date().toISOString();
    for (const [id, target] of [
      ["j1", `${pool}/data`],
      ["j2", `${pool}/data`],
      ["j3", null],
    ] as const) {
      insertSyncJob(s.h.database.db, {
        share: { id: `share-${id}`, address: "//nas/a", username: "me", encryptedPassword: "x", createdAt: now, updatedAt: now },
        job: {
          id,
          name: `Job ${id}`,
          shareId: `share-${id}`,
          sourceSubpath: "",
          poolId: disk.poolId,
          destinationPath: "data/x",
          mirror: false,
          excludes: [],
          createdAt: now,
          updatedAt: now,
        },
      });
      insertSyncRun(s.h.database.db, {
        id: `run-${id}`,
        jobId: id,
        jobName: `Job ${id}`,
        poolId: disk.poolId,
        poolName: pool,
        diskLabel: "Disk",
        trigger: "manual",
        status: "succeeded",
        queuedAt: now,
        endedAt: now,
        snapshotName: target === null ? null : "notlost-auto-20260310T120000Z",
        snapshotDataset: target,
      });
    }

    const datasets = await s.snapshots.listDatasets(disk.poolId);

    expect(
      datasets.map(({ name, path, type, mountpoint, browsable, snapshotCount }) => ({
        name,
        path,
        type,
        mountpoint,
        browsable,
        snapshotCount,
      })),
    ).toEqual([
      { name: pool, path: "", type: "filesystem", mountpoint: `/${pool}`, browsable: true, snapshotCount: 0 },
      { name: `${pool}/data`, path: "data", type: "filesystem", mountpoint: `/${pool}/data`, browsable: true, snapshotCount: 2 },
      {
        name: `${pool}/data/child`,
        path: "data/child",
        type: "filesystem",
        mountpoint: `/${pool}/data/child`,
        browsable: true,
        snapshotCount: 1,
      },
      { name: `${pool}/data/off`, path: "data/off", type: "filesystem", mountpoint: null, browsable: false, snapshotCount: 0 },
      { name: `${pool}/secret`, path: "secret", type: "filesystem", mountpoint: `/${pool}/secret`, browsable: false, snapshotCount: 0 },
      { name: `${pool}/vol`, path: "vol", type: "zvol", mountpoint: null, browsable: false, snapshotCount: 0 },
    ]);
    expect(datasets.map((dataset) => dataset.retention)).toEqual([
      { source: "pool", from: null, policy: policy(3, 0, 0, 1) },
      { source: "own", from: `${pool}/data`, policy: policy(10, 0, 0, 1) },
      { source: "parent", from: `${pool}/data`, policy: policy(10, 0, 0, 1) },
      { source: "parent", from: `${pool}/data`, policy: policy(10, 0, 0, 1) },
      { source: "pool", from: null, policy: policy(3, 0, 0, 1) },
      { source: "pool", from: null, policy: policy(3, 0, 0, 1) },
    ]);
    expect(datasets[1]?.jobs).toEqual([
      { id: "j1", name: "Job j1" },
      { id: "j2", name: "Job j2" },
    ]);
    expect(datasets.filter((dataset) => dataset.jobs.length > 0)).toHaveLength(1);
  });
});

const ids = (jobs: readonly { readonly id: string }[]): string[] => jobs.map((job) => job.id).toSorted();

describe("the dataset list's space and the jobs copying into each dataset", () => {
  it("gives each dataset's used and available bytes, and the jobs whose folder falls in it or below it, by path parts", async () => {
    const disk = await s.awakeDisk({
      datasets: [
        { name: "data", usedBytes: 100 },
        { name: "data/child", usedBytes: 50 },
        { name: "data-old", usedBytes: 7 },
        { name: "vol", type: "zvol", usedBytes: 25 },
      ],
    });
    const pool = disk.poolName;
    s.seedOn([`${pool}/data/child`], { name: "notlost-manual-20260309T120000Z", createdAt: "2026-03-09T12:00:00Z", usedBytes: 5 });
    const now = new Date().toISOString();
    for (const [id, destinationPath] of [
      ["j1", "data/x"],
      ["j2", "data/child/y"],
      ["j3", "data-old/z"],
      ["j4", "photos"],
    ] as const) {
      insertSyncJob(s.h.database.db, {
        share: { id: `share-${id}`, address: "//nas/a", username: "me", encryptedPassword: "x", createdAt: now, updatedAt: now },
        job: {
          id,
          name: `Job ${id}`,
          shareId: `share-${id}`,
          sourceSubpath: "",
          poolId: disk.poolId,
          destinationPath,
          mirror: false,
          excludes: [],
          createdAt: now,
          updatedAt: now,
        },
      });
    }

    const datasets = await s.snapshots.listDatasets(disk.poolId);

    expect(datasets.map((dataset) => [dataset.path, dataset.usedBytes, ids(dataset.jobsCopyingInto)])).toEqual([
      ["", 187, ["j1", "j2", "j3", "j4"]],
      ["data", 155, ["j1", "j2"]],
      ["data-old", 7, ["j3"]],
      ["data/child", 55, ["j2"]],
      ["vol", 25, []],
    ]);
    expect(new Set(datasets.map((dataset) => dataset.availableBytes)).size).toBe(1);
    expect(datasets[0]?.availableBytes).toBeGreaterThan(0);
    expect(datasets[1]?.jobsCopyingInto).toContainEqual({ id: "j1", name: "Job j1" });
  });
});

describe("the dataset list's property columns", () => {
  it("gives each dataset's compression, quota and read-only as the host reads them", async () => {
    const disk = await s.awakeDisk({ datasets: [{ name: "data" }, { name: "data/child" }, { name: "vol", type: "zvol" }] });
    const pool = disk.poolName;
    await s.h.zfsHost.fileSystem.setProperties(`${pool}/data`, { compression: "lz4", quotaBytes: 4096 });
    await s.h.zfsHost.fileSystem.setProperties(`${pool}/vol`, { readOnly: true });

    const datasets = await s.snapshots.listDatasets(disk.poolId);

    expect(datasets.map((dataset) => [dataset.path, dataset.compression, dataset.quotaBytes, dataset.readOnly])).toEqual([
      ["", "off", null, false],
      ["data", "lz4", 4096, false],
      // Compression is inherited; a quota is the dataset's own.
      ["data/child", "lz4", null, false],
      ["vol", "off", null, true],
    ]);
  });

  it("gives a zvol's size and whether it is sparse, and null for a filesystem", async () => {
    const disk = await s.awakeDisk({
      datasets: [
        { name: "data" },
        { name: "thick", type: "zvol", sizeBytes: 8 * 1024 * 1024 },
        { name: "thin", type: "zvol", sparse: true },
      ],
    });

    const datasets = await s.snapshots.listDatasets(disk.poolId);

    expect(datasets.map((dataset) => [dataset.path, dataset.sizeBytes, dataset.sparse])).toEqual([
      ["", null, null],
      ["data", null, null],
      ["thick", 8 * 1024 * 1024, false],
      ["thin", 1024 * 1024, true],
    ]);
  });
});

describe("a manual snapshot", () => {
  it("is taken on the chosen dataset and those below it, named by the UTC time, and comes back in that dataset's scope", async () => {
    const disk = await nestedDisk();
    const pool = disk.poolName;

    const created = await s.snapshots.create(disk.poolId, { dataset: `${pool}/data`, label: "  Before upgrade  " });
    expect(created).toMatchObject({
      name: "notlost-manual-20260310T120000Z",
      datasets: [`${pool}/data`],
      kind: "manual",
      label: "Before upgrade",
      createdAt: NOW,
      protection: "none",
      actions: ["protect", "remove"],
    });
    expect(await s.namesOn(`${pool}/data/child`)).toEqual(["notlost-manual-20260310T120000Z"]);
    expect(await s.namesOn(pool)).toEqual([]);
    expect(await s.namesOn(`${pool}/database`)).toEqual([]);

    await tick(1000);
    const blank = await s.snapshots.create(disk.poolId, { dataset: pool, label: "   " });
    expect(blank).toMatchObject({ name: "notlost-manual-20260310T120001Z", datasets: [pool], label: null });
    expect(s.h.client.callsTo("zfs.snapshot")[1]).not.toContain("label");
    expect(await s.namesOn(`${pool}/database`)).toEqual(["notlost-manual-20260310T120001Z"]);
    expect(s.h.audit).toEqual([]);
  });

  it("refuses a dataset the pool doesn't have, and a label the contract would refuse", async () => {
    const disk = await s.awakeDisk();
    await expect(s.snapshots.create(disk.poolId, { dataset: `${disk.poolName}/nope` })).rejects.toMatchObject({
      code: "dataset-not-found",
    });
    await expect(s.snapshots.create(disk.poolId, { dataset: disk.poolName, label: "a".repeat(201) })).rejects.toThrow(/200/);
    await expect(s.snapshots.create(disk.poolId, { dataset: disk.poolName, label: "bad\u0007bell" })).rejects.toThrow(/control characters/);
    expect(s.h.client.callsTo("zfs.snapshot")).toEqual([]);
  });

  it("needs the disk awake, and treats a pool gone since as asleep", async () => {
    const asleep = s.h.add();
    const disk = await s.awakeDisk();
    await expect(s.snapshots.create(asleep.poolId, { dataset: asleep.poolName })).rejects.toMatchObject({ code: "asleep" });

    // Exported behind the server's back: the next presence pass hasn't seen it yet.
    await s.h.zfsHost.fileSystem.exportPool(disk.poolName);
    expect(s.h.disks.state(disk.id).poolImported).toBe(true);
    await expect(s.snapshots.create(disk.poolId, { dataset: disk.poolName })).rejects.toMatchObject({ code: "asleep" });
    s.h.client.failNext("zfs.listSnapshots", new HelperError("NotFound", `Pool ${disk.poolName} is not imported.`));
    await expect(s.snapshots.list(disk.poolId, {})).rejects.toMatchObject({ code: "asleep" });
  });

  it("refuses to take, remove, protect or unprotect a snapshot of a pool open read-only, which still lists", async () => {
    const disk = await s.awakeDisk({ readOnly: true });
    s.seed(disk.poolName, { name: "notlost-auto-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z" });
    const names = { names: ["notlost-auto-20260301T000000Z"], confirmOther: true };
    const readOnly = { code: "read-only", message: `Pool ${disk.poolName} is open read-only.` };

    await expect(s.snapshots.create(disk.poolId, { dataset: disk.poolName })).rejects.toMatchObject(readOnly);
    await expect(s.snapshots.remove(disk.poolId, names)).rejects.toMatchObject(readOnly);
    await expect(s.snapshots.protect(disk.poolId, names)).rejects.toMatchObject(readOnly);
    await expect(s.snapshots.unprotect(disk.poolId, names)).rejects.toMatchObject(readOnly);
    expect(s.h.client.calls.filter((call) => /^zfs\.(snapshot|hold|release|destroySnapshots) /.test(call))).toEqual([]);
    expect((await s.snapshots.list(disk.poolId, {})).snapshots).toHaveLength(1);
    await expect(s.snapshots.retention.preview(disk.poolId, { policy: DEFAULT_RETENTION })).resolves.toMatchObject({ available: true });
  });

  it("answers read-only when the helper finds the pool open read-only", async () => {
    const disk = await s.awakeDisk();
    s.h.client.failNext("zfs.snapshot", new HelperError("NotAllowed", "The pool is read-only.", { reason: "pool-read-only" }));

    await expect(s.snapshots.create(disk.poolId, { dataset: disk.poolName })).rejects.toMatchObject({ code: "read-only" });
  });

  it("answers disk-busy, zfs-failed and helper-unavailable", async () => {
    const disk = await s.awakeDisk();
    const body = { dataset: disk.poolName };

    s.h.client.failNext("zfs.snapshot", new HelperError("Busy", `Pool ${disk.poolName} is in use.`));
    await expect(s.snapshots.create(disk.poolId, body)).rejects.toMatchObject({ code: "disk-busy" });

    await s.snapshots.create(disk.poolId, body);
    await expect(s.snapshots.create(disk.poolId, body)).rejects.toMatchObject({
      code: "zfs-failed",
      message: expect.stringContaining("dataset already exists"),
    });
    // A missing snapshot of an imported pool is not a pool gone.
    s.h.client.failNext("zfs.listHolds", new HelperError("NotFound", `Snapshot ${disk.poolName}@x does not exist.`));
    s.seed(disk.poolName, { name: "notlost-auto-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z", holds: ["notlost"] });
    await expect(s.snapshots.list(disk.poolId, {})).rejects.toMatchObject({ code: "zfs-failed" });

    s.h.client.setUnavailable(true);
    await expect(s.snapshots.list(disk.poolId, {})).rejects.toMatchObject({ code: "helper-unavailable" });
  });
});

async function seeded() {
  const disk = await s.awakeDisk();
  s.seed(
    disk.poolName,
    { name: "notlost-auto-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z", usedBytes: 100 },
    { name: "notlost-manual-20260302T000000Z", createdAt: "2026-03-02T00:00:00Z", usedBytes: 50 },
    { name: "notlost-auto-20260303T000000Z", createdAt: "2026-03-03T00:00:00Z", holds: ["notlost"] },
    { name: "notlost-auto-20260304T000000Z", createdAt: "2026-03-04T00:00:00Z", holds: ["zrepl"] },
    { name: "notlost-auto-20260305T000000Z", createdAt: "2026-03-05T00:00:00Z" },
    { name: "notlost-auto-20260306T000000Z", createdAt: "2026-03-06T00:00:00Z" },
    { name: "autosnap_2026-03-07_daily", createdAt: "2026-03-07T00:00:00Z", usedBytes: 7 },
  );
  s.h.zfsHost.addClone(`${disk.poolName}/data@notlost-auto-20260306T000000Z`, `${disk.poolName}/restore`);
  s.snapshots.registerViewedProvider(() => new Set([`${disk.poolName}/data@notlost-auto-20260305T000000Z`]));
  return disk;
}

describe("removal", () => {
  const asked = [
    "notlost-auto-20260301T000000Z",
    "notlost-manual-20260302T000000Z",
    "notlost-auto-20260301T000000Z",
    "notlost-auto-20260399T000000Z",
    "autosnap_2026-03-07_daily",
    "notlost-auto-20260303T000000Z",
    "notlost-auto-20260304T000000Z",
    "notlost-auto-20260305T000000Z",
    "notlost-auto-20260306T000000Z",
  ];

  it("previews the whole disk per dataset@name: a name goes on all its datasets or none, changing nothing", async () => {
    const disk = await seeded();
    const pool = disk.poolName;
    const data = `${pool}/data`;

    const preview = await s.snapshots.previewRemoval(disk.poolId, { names: asked });

    expect(preview.removable).toEqual([
      { dataset: pool, name: "notlost-auto-20260301T000000Z", reclaimBytes: 100 },
      { dataset: data, name: "notlost-auto-20260301T000000Z", reclaimBytes: 100 },
      { dataset: pool, name: "notlost-manual-20260302T000000Z", reclaimBytes: 50 },
      { dataset: data, name: "notlost-manual-20260302T000000Z", reclaimBytes: 50 },
      { dataset: pool, name: "autosnap_2026-03-07_daily", reclaimBytes: 7 },
      { dataset: data, name: "autosnap_2026-03-07_daily", reclaimBytes: 7 },
    ]);
    expect(preview.totalReclaimBytes).toBe(314);
    expect(preview.others).toEqual(["autosnap_2026-03-07_daily"]);
    expect(preview.refused.map(({ dataset, name, reason }) => [dataset, name, reason])).toEqual([
      [pool, "notlost-auto-20260399T000000Z", "not-found"],
      [pool, "notlost-auto-20260303T000000Z", "protected"],
      [data, "notlost-auto-20260303T000000Z", "protected"],
      [pool, "notlost-auto-20260304T000000Z", "protected"],
      [data, "notlost-auto-20260304T000000Z", "protected"],
      // Viewed on `data` only, refused on the pool root as well.
      [pool, "notlost-auto-20260305T000000Z", "being-viewed"],
      [data, "notlost-auto-20260305T000000Z", "being-viewed"],
      // The clone is of `data`'s; the root's goes with it.
      [pool, "notlost-auto-20260306T000000Z", "zfs-refused"],
      [data, "notlost-auto-20260306T000000Z", "zfs-refused"],
    ]);
    expect(preview.refused.at(-1)?.message).toContain("dependent clones");
    // Only the targets that passed the server's checks reach the dry run; the total is asked again without the clone's name.
    const calls = s.destroyCalls();
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.dryRun)).toBe(true);
    expect(calls[0]?.targets.map((target) => target.name)).not.toContain("notlost-auto-20260303T000000Z");
    expect(calls[1]?.targets).toHaveLength(6);
    expect(await s.names(pool)).toHaveLength(7);
    expect(s.h.audit).toEqual([]);
  });

  it("previews a dataset scope on that dataset only", async () => {
    const disk = await seeded();
    const preview = await s.snapshots.previewRemoval(disk.poolId, {
      dataset: disk.poolName,
      names: ["notlost-auto-20260305T000000Z", "notlost-auto-20260306T000000Z"],
    });
    expect(preview).toEqual({
      removable: [
        { dataset: disk.poolName, name: "notlost-auto-20260305T000000Z", reclaimBytes: 0 },
        { dataset: disk.poolName, name: "notlost-auto-20260306T000000Z", reclaimBytes: 0 },
      ],
      refused: [],
      others: [],
      totalReclaimBytes: 0,
    });
    expect(s.destroyCalls()).toHaveLength(1);
  });

  it("has a total of 0 when nothing can go, without a dry run", async () => {
    const disk = await seeded();
    await expect(s.snapshots.previewRemoval(disk.poolId, { names: ["notlost-auto-20260303T000000Z"] })).resolves.toMatchObject({
      removable: [],
      totalReclaimBytes: 0,
    });
    expect(s.h.client.callsTo("zfs.destroySnapshots")).toEqual([]);
  });

  it("needs confirmOther for an Other snapshot before any zfs change", async () => {
    const disk = await seeded();
    await expect(
      s.snapshots.remove(disk.poolId, { names: ["notlost-auto-20260301T000000Z", "autosnap_2026-03-07_daily"] }),
    ).rejects.toMatchObject({
      code: "confirmation-required",
      message: expect.stringContaining("not made by NotLost"),
    });
    await expect(s.snapshots.protect(disk.poolId, { names: ["autosnap_2026-03-07_daily"], confirmOther: false })).rejects.toMatchObject({
      code: "confirmation-required",
    });
    expect(s.h.client.callsTo("zfs.destroySnapshots")).toEqual([]);
    expect(s.h.client.callsTo("zfs.hold")).toEqual([]);
    expect(s.h.audit).toEqual([]);
  });

  it("checks again on the server, destroys one dataset@name per call and writes one audit entry naming each", async () => {
    const disk = await seeded();
    const pool = disk.poolName;
    const data = `${pool}/data`;

    const results = await s.snapshots.remove(disk.poolId, { names: asked, confirmOther: true });

    expect(results.map(({ dataset, name, ok }) => [dataset, name, ok])).toEqual([
      [pool, "notlost-auto-20260301T000000Z", true],
      [data, "notlost-auto-20260301T000000Z", true],
      [pool, "notlost-manual-20260302T000000Z", true],
      [data, "notlost-manual-20260302T000000Z", true],
      [pool, "notlost-auto-20260399T000000Z", false],
      [pool, "autosnap_2026-03-07_daily", true],
      [data, "autosnap_2026-03-07_daily", true],
      [pool, "notlost-auto-20260303T000000Z", false],
      [data, "notlost-auto-20260303T000000Z", false],
      [pool, "notlost-auto-20260304T000000Z", false],
      [data, "notlost-auto-20260304T000000Z", false],
      [pool, "notlost-auto-20260305T000000Z", false],
      [data, "notlost-auto-20260305T000000Z", false],
      [pool, "notlost-auto-20260306T000000Z", false],
      [data, "notlost-auto-20260306T000000Z", false],
    ]);
    expect(results[7]?.message).toMatch(/protected/);
    expect(results[11]?.message).toMatch(/Browse/);
    expect(results[13]?.message).toContain("dependent clones");
    const real = s.destroyCalls().filter((call) => !call.dryRun);
    expect(real.map((call) => call.targets)).toEqual([
      [{ dataset: pool, name: "notlost-auto-20260301T000000Z" }],
      [{ dataset: data, name: "notlost-auto-20260301T000000Z" }],
      [{ dataset: pool, name: "notlost-manual-20260302T000000Z" }],
      [{ dataset: data, name: "notlost-manual-20260302T000000Z" }],
      [{ dataset: pool, name: "autosnap_2026-03-07_daily" }],
      [{ dataset: data, name: "autosnap_2026-03-07_daily" }],
    ]);
    expect(await s.namesOn(pool)).not.toContain("notlost-auto-20260301T000000Z");
    expect(await s.namesOn(pool)).toContain("notlost-auto-20260306T000000Z");
    expect(s.h.audit).toEqual([
      {
        action: "snapshot-remove",
        disk: { id: disk.id, name: `Disk ${disk.id}` },
        pool: { id: disk.poolId, name: disk.poolName },
        result: "failed",
        detail: expect.stringContaining(`${pool}@notlost-auto-20260301T000000Z: removed; ${data}@notlost-auto-20260301T000000Z: removed;`),
      },
    ]);
    expect(s.h.audit[0]?.detail).toContain(`${data}@autosnap_2026-03-07_daily (not made by NotLost): removed`);
    expect(s.h.audit[0]?.detail).toContain(`${pool}@notlost-auto-20260303T000000Z: failed: The snapshot is protected`);
  });

  it("removes in a dataset scope on that dataset only, and audits it as succeeded", async () => {
    const disk = await seeded();
    const results = await s.snapshots.remove(disk.poolId, { dataset: `${disk.poolName}/data`, names: ["notlost-auto-20260301T000000Z"] });
    expect(results).toEqual([{ dataset: `${disk.poolName}/data`, name: "notlost-auto-20260301T000000Z", ok: true, message: null }]);
    expect(await s.namesOn(`${disk.poolName}/data`)).not.toContain("notlost-auto-20260301T000000Z");
    expect(await s.namesOn(disk.poolName)).toContain("notlost-auto-20260301T000000Z");
    expect(s.h.audit).toMatchObject([{ action: "snapshot-remove", result: "succeeded" }]);
    await expect(s.snapshots.remove(disk.poolId, { dataset: `${disk.poolName}/nope`, names: ["x"] })).rejects.toMatchObject({
      code: "dataset-not-found",
    });
  });

  it("refuses more than 500 dataset@name in one request", async () => {
    const disk = await s.awakeDisk({ datasets: [{ name: "data" }, { name: "more" }] });
    const names = Array.from({ length: 167 }, (_, i) => `notlost-auto-2026030${(i % 9) + 1}T${String(100000 + i)}Z`);
    s.seedOn(
      [disk.poolName, `${disk.poolName}/data`, `${disk.poolName}/more`],
      ...names.map((name) => ({ name, createdAt: "2026-03-01T00:00:00Z" })),
    );
    await expect(s.snapshots.remove(disk.poolId, { names })).rejects.toMatchObject({ code: "invalid-request" });
    expect(s.h.client.callsTo("zfs.destroySnapshots")).toEqual([]);
  });
});

describe("protection", () => {
  it("holds and releases tag notlost per dataset@name, passing over those that have it or lack it", async () => {
    const disk = await s.awakeDisk();
    const pool = disk.poolName;
    const data = `${pool}/data`;
    s.seedOn([pool], { name: "notlost-auto-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z" });
    s.seedOn([data], { name: "notlost-auto-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z", holds: ["notlost"] });
    s.seedOn([pool], { name: "notlost-manual-20260302T000000Z", createdAt: "2026-03-02T00:00:00Z", holds: ["zrepl"] });

    const protectedNow = await s.snapshots.protect(disk.poolId, { names: ["notlost-auto-20260301T000000Z", "notlost-x"] });
    expect(protectedNow).toEqual([
      { dataset: pool, name: "notlost-auto-20260301T000000Z", ok: true, message: null },
      { dataset: data, name: "notlost-auto-20260301T000000Z", ok: true, message: "already protected" },
      { dataset: pool, name: "notlost-x", ok: false, message: expect.stringContaining("no such snapshot") },
    ]);
    expect(s.h.client.callsTo("zfs.hold")).toEqual([
      `zfs.hold ${JSON.stringify({ dataset: pool, name: "notlost-auto-20260301T000000Z" })}`,
    ]);
    expect((await s.snapshots.list(disk.poolId, {})).snapshots.find((one) => one.name === "notlost-auto-20260301T000000Z")).toMatchObject({
      protection: "protected",
      actions: ["unprotect"],
    });

    const released = await s.snapshots.unprotect(disk.poolId, {
      dataset: pool,
      names: ["notlost-auto-20260301T000000Z", "notlost-manual-20260302T000000Z"],
    });
    expect(released).toEqual([
      { dataset: pool, name: "notlost-auto-20260301T000000Z", ok: true, message: null },
      { dataset: pool, name: "notlost-manual-20260302T000000Z", ok: true, message: "was not protected" },
    ]);
    expect(s.h.client.callsTo("zfs.release")).toHaveLength(1);
    expect(await s.snapshots.list(disk.poolId, {})).toMatchObject({
      snapshots: expect.arrayContaining([
        expect.objectContaining({ name: "notlost-auto-20260301T000000Z", protection: "partly-protected" }),
      ]),
    });
    expect(s.h.audit).toMatchObject([
      { action: "snapshot-protect", result: "failed", disk: { id: disk.id }, pool: { id: disk.poolId } },
      { action: "snapshot-unprotect", result: "succeeded", disk: { id: disk.id }, pool: { id: disk.poolId } },
    ]);
    expect(s.h.audit[1]?.detail).toBe(
      `${pool}@notlost-auto-20260301T000000Z: unprotected; ${pool}@notlost-manual-20260302T000000Z: was not protected.`,
    );
  });

  it("protects an Other snapshot once confirmed, and audits it as not made by NotLost", async () => {
    const disk = await s.awakeDisk();
    s.seedOn([`${disk.poolName}/data`], { name: "autosnap_2026-03-03_daily", createdAt: "2026-03-03T00:00:00Z" });

    const results = await s.snapshots.protect(disk.poolId, { names: ["autosnap_2026-03-03_daily"], confirmOther: true });

    expect(results).toEqual([{ dataset: `${disk.poolName}/data`, name: "autosnap_2026-03-03_daily", ok: true, message: null }]);
    expect(s.h.audit).toMatchObject([
      {
        action: "snapshot-protect",
        result: "succeeded",
        detail: `${disk.poolName}/data@autosnap_2026-03-03_daily (not made by NotLost): protected.`,
      },
    ]);
  });

  it("stops at a busy helper with disk-busy, auditing what was done", async () => {
    const disk = await s.awakeDisk();
    s.seedOn([disk.poolName], { name: "notlost-auto-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z" });
    s.seedOn([disk.poolName], { name: "notlost-auto-20260302T000000Z", createdAt: "2026-03-02T00:00:00Z" });
    const call = s.h.client.call.bind(s.h.client);
    let holds = 0;
    vi.spyOn(s.h.client, "call").mockImplementation(async (operation, args, options) => {
      if (operation === "zfs.hold" && ++holds === 2) throw new HelperError("Busy", "Pool is in use.");
      return call(operation, args, options);
    });

    await expect(
      s.snapshots.protect(disk.poolId, { names: ["notlost-auto-20260301T000000Z", "notlost-auto-20260302T000000Z"] }),
    ).rejects.toMatchObject({ code: "disk-busy" });
    expect(s.h.audit).toMatchObject([{ action: "snapshot-protect", result: "failed", detail: expect.stringContaining("Stopped") }]);
  });
});

describe("the after-run hook", () => {
  it("snapshots the dataset holding the destination and those below it, not its siblings or the root", async () => {
    const disk = await nestedDisk();
    const pool = disk.poolName;

    const { outcome, log } = await s.runHook(disk, { destination: "data/photos" });

    expect(outcome).toEqual({ snapshot: { dataset: `${pool}/data`, name: "notlost-auto-20260310T120000Z" } });
    expect(log[0]).toBe("step snapshot");
    expect(log).toContain(`info Took snapshot ${pool}/data@notlost-auto-20260310T120000Z and of the datasets below it.`);
    expect(await s.namesOn(`${pool}/data`)).toEqual(["notlost-auto-20260310T120000Z"]);
    expect(await s.namesOn(`${pool}/data/child`)).toEqual(["notlost-auto-20260310T120000Z"]);
    expect(await s.namesOn(pool)).toEqual([]);
    expect(await s.namesOn(`${pool}/database`)).toEqual([]);

    await tick(1000);
    const root = await s.runHook(disk, { destination: "photos" });
    expect(root.outcome).toEqual({ snapshot: { dataset: pool, name: "notlost-auto-20260310T120001Z" } });
  });

  it("warns snapshot-failed and takes none when no mounted dataset holds the destination", async () => {
    const disk = await s.awakeDisk({ datasets: [{ name: "", canMount: "off" }, { name: "data" }] });

    const { outcome, log } = await s.runHook(disk, { destination: "photos" });

    expect(outcome).toEqual({ warning: { code: "snapshot-failed", message: expect.stringContaining("no mounted dataset") } });
    expect(log).toEqual(["step snapshot"]);
    expect(s.h.client.callsTo("zfs.snapshot")).toEqual([]);
  });

  it("prunes only the target's datasets, only their unheld, unviewed automatic snapshots, one dataset@name per destroy, oldest first", async () => {
    const disk = await nestedDisk();
    const pool = disk.poolName;
    const data = `${pool}/data`;
    const child = `${pool}/data/child`;
    s.seedOn([pool, data, child, `${pool}/database`], ...autos("20260306", "20260308"));
    s.seedOn([child], ...autos("20260307"));
    s.seedOn([data], { name: "notlost-manual-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z" });
    s.seedOn([data], { name: "autosnap_2026-03-01_daily", createdAt: "2026-03-01T00:00:00Z" });
    s.seedOn([data], { name: "notlost-auto-20260302T120000Z", createdAt: "2026-03-02T12:00:00Z", holds: ["zrepl"] });
    s.seedOn([data], { name: "notlost-auto-20260303T120000Z", createdAt: "2026-03-03T12:00:00Z" });
    s.snapshots.registerViewedProvider(() => new Set([`${data}@notlost-auto-20260303T120000Z`, `${data}@notlost-auto-20260306T120000Z`]));
    s.snapshots.retention.save(disk.poolId, policy(1), { confirmLowering: true });

    const { outcome, log } = await s.runHook(disk);

    expect(outcome).toEqual({ snapshot: { dataset: data, name: "notlost-auto-20260310T120000Z" } });
    expect(log).toContain("step pruning");
    expect(log).toContain(
      `info Kept until the next prune, being viewed: ${data}@notlost-auto-20260303T120000Z, ${data}@notlost-auto-20260306T120000Z.`,
    );
    const destroys = s.destroyCalls();
    expect(destroys[0]).toEqual({
      dryRun: true,
      targets: [
        { dataset: child, name: "notlost-auto-20260306T120000Z" },
        { dataset: child, name: "notlost-auto-20260307T120000Z" },
        { dataset: data, name: "notlost-auto-20260308T120000Z" },
        { dataset: child, name: "notlost-auto-20260308T120000Z" },
      ],
    });
    expect(destroys.slice(1).map((call) => call.targets)).toEqual(destroys[0]?.targets.map((target) => [target]));
    expect(destroys.slice(1).every((call) => !call.dryRun)).toBe(true);
    expect(await s.namesOn(data)).toEqual([
      "notlost-manual-20260301T000000Z",
      "autosnap_2026-03-01_daily",
      "notlost-auto-20260302T120000Z",
      "notlost-auto-20260303T120000Z",
      "notlost-auto-20260306T120000Z",
      "notlost-auto-20260310T120000Z",
    ]);
    expect(await s.namesOn(child)).toEqual(["notlost-auto-20260310T120000Z"]);
    expect(await s.namesOn(pool)).toEqual(["notlost-auto-20260306T120000Z", "notlost-auto-20260308T120000Z"]);
    expect(await s.namesOn(`${pool}/database`)).toHaveLength(2);
    expect(s.h.audit).toEqual([
      {
        action: "snapshot-prune",
        disk: { id: disk.id, name: `Disk ${disk.id}` },
        pool: { id: disk.poolId, name: disk.poolName },
        result: "succeeded",
        detail: [
          `${child}@notlost-auto-20260306T120000Z: removed`,
          `${child}@notlost-auto-20260307T120000Z: removed`,
          `${data}@notlost-auto-20260308T120000Z: removed`,
          `${child}@notlost-auto-20260308T120000Z: removed.`,
        ].join("; "),
      },
    ]);
  });

  it("prunes each dataset by its effective policy: its own, else its parent's, else the disk's", async () => {
    const disk = await nestedDisk();
    const pool = disk.poolName;
    const data = `${pool}/data`;
    const child = `${pool}/data/child`;
    s.seedOn([data, child], ...autos("20260308", "20260309"));
    s.snapshots.retention.save(disk.poolId, policy(1), { confirmLowering: true });
    await s.snapshots.retention.saveDataset(disk.poolId, data, policy(3), {});

    await s.runHook(disk);
    // `child` inherits `data`'s 3 days whole.
    expect(await s.namesOn(child)).toHaveLength(3);
    expect(await s.namesOn(data)).toHaveLength(3);

    await s.snapshots.retention.saveDataset(disk.poolId, child, policy(1), { confirmLowering: true });
    await tick(1000);
    await s.runHook(disk);
    expect(await s.namesOn(child)).toEqual(["notlost-auto-20260310T120001Z"]);
    expect(await s.namesOn(data)).toEqual([
      "notlost-auto-20260308T120000Z",
      "notlost-auto-20260309T120000Z",
      "notlost-auto-20260310T120001Z",
    ]);
  });

  it("prunes at most 500 per prune, oldest first", async () => {
    const disk = await s.awakeDisk();
    const data = `${disk.poolName}/data`;
    const old = Array.from({ length: 501 }, (_, i) => ({
      name: `notlost-auto-20250101T${String(i).padStart(6, "0")}Z`,
      createdAt: new Date(Date.parse("2025-01-01T00:00:00Z") + i * 1000).toISOString(),
    }));
    s.seedOn([data], ...old);
    s.snapshots.retention.save(disk.poolId, policy(1), { confirmLowering: true });

    await s.runHook(disk);

    const destroys = s.destroyCalls();
    expect(destroys[0]?.targets).toHaveLength(500);
    expect(destroys.slice(1)).toHaveLength(500);
    expect(destroys.slice(1).every((call) => call.targets.length === 1 && !call.dryRun)).toBe(true);
    expect(await s.namesOn(data)).toEqual([old[500]?.name, "notlost-auto-20260310T120000Z"]);
  });

  it("prunes nothing and warns when a snapshot was made after the clock's time, as after a clock set back", async () => {
    const disk = await s.awakeDisk();
    const data = `${disk.poolName}/data`;
    s.seedOn([data], ...autos("20260306", "20260308", "20260309"));
    vi.setSystemTime("2026-03-09T00:00:00.000Z");

    const { outcome, log } = await s.runHook(disk);

    expect(outcome).toEqual({
      snapshot: { dataset: data, name: "notlost-auto-20260309T000000Z" },
      warning: { code: "prune-failed", message: expect.stringContaining(`${data}@notlost-auto-20260309T120000Z was made after`) },
    });
    expect(log).toContain("step pruning");
    expect(s.destroyCalls()).toEqual([]);
    expect(await s.namesOn(data)).toHaveLength(4);
  });

  it("warns when cancelled before the snapshot or before pruning", async () => {
    const disk = await s.awakeDisk();
    await expect(s.runHook(disk, { signal: AbortSignal.abort() })).resolves.toMatchObject({
      outcome: { warning: { code: "snapshot-cancelled" } },
      log: [],
    });

    const controller = new AbortController();
    const release = s.h.client.hold("zfs.snapshot");
    const running = s.runHook(disk, { signal: controller.signal });
    await tick(0);
    controller.abort();
    release();

    await expect(running).resolves.toMatchObject({
      outcome: {
        snapshot: { dataset: `${disk.poolName}/data`, name: "notlost-auto-20260310T120000Z" },
        warning: { code: "prune-cancelled" },
      },
    });
    expect(s.h.client.callsTo("zfs.listSnapshots")).toEqual([]);
  });

  it("warns on a failed snapshot and does not prune", async () => {
    const disk = await s.awakeDisk();
    s.h.client.failNext("zfs.snapshot", new HelperError("CommandFailed", "cannot create snapshot: out of space"));

    const { outcome, log } = await s.runHook(disk);

    expect(outcome).toEqual({ warning: { code: "snapshot-failed", message: expect.stringContaining("out of space") } });
    expect(log).toEqual(["step snapshot"]);
    expect(s.h.client.callsTo("zfs.listSnapshots")).toEqual([]);
  });

  it("runs one after another with a manual action on the same disk", async () => {
    const disk = await s.awakeDisk();
    void s.snapshots;
    const release = s.h.client.hold("zfs.snapshot");

    const hook = s.runHook(disk);
    await tick(0);
    const manual = s.snapshots.create(disk.poolId, { dataset: disk.poolName, label: "By hand" });
    await tick(0);
    expect(s.trace).toEqual(["start dataset.list", "end dataset.list", "start zfs.snapshot"]);
    release();
    await Promise.all([hook, manual]);

    for (let i = 0; i < s.trace.length; i += 2) {
      expect(s.trace[i + 1]).toBe(s.trace[i]?.replace("start", "end"));
    }
    expect(s.h.client.callsTo("zfs.snapshot").map((call) => JSON.parse(call.slice(call.indexOf(" ") + 1)).name)).toEqual([
      "notlost-auto-20260310T120000Z",
      "notlost-manual-20260310T120000Z",
    ]);
  });
});

describe("the hand lease", () => {
  it("is extended by a snapshot action and by the retention preview", async () => {
    const disk = s.h.add({ datasets: [{ name: "data" }] });
    await s.h.disks.ready;
    await s.h.disks.wake(disk.id);

    await tick(TEN_MINUTES - 1000);
    await s.snapshots.create(disk.poolId, { dataset: disk.poolName });
    await tick(TEN_MINUTES - 1000);
    await s.snapshots.retention.preview(disk.poolId, { policy: DEFAULT_RETENTION });
    await tick(TEN_MINUTES - 1000);
    expect(s.h.disks.state(disk.id).power).toBe("awake");

    await tick(1000);
    await tick(0);
    expect(s.h.disks.state(disk.id).power).toBe("asleep");
  });

  it("is never taken by one", async () => {
    const disk = await s.awakeDisk();
    await s.snapshots.create(disk.poolId, { dataset: disk.poolName });
    await s.snapshots.list(disk.poolId, {});
    expect(s.h.disks.state(disk.id).leases.map((lease) => lease.kind)).not.toContain("hand");
  });
});

describe("retention", () => {
  it("defaults to 7 days, 4 weeks, 6 months and 0 years, and works while the disk is asleep", async () => {
    const disk = s.h.add();
    await s.h.disks.ready;
    expect(s.snapshots.retention.get(disk.poolId)).toEqual({ disk: DEFAULT_RETENTION, datasets: [] });
    expect(() => s.snapshots.retention.get("nope")).toThrow(expect.objectContaining({ code: "not-found" }));
    expect(s.snapshots.retention.save(disk.poolId, policy(8, 4, 6, 1), {})).toEqual({ disk: policy(8, 4, 6, 1), datasets: [] });
  });

  it("asks for confirmation when a count of the disk's policy goes down, and destroys nothing on save", async () => {
    const disk = await s.awakeDisk();
    s.seed(disk.poolName, { name: "notlost-auto-20260101T000000Z", createdAt: "2026-01-01T00:00:00Z" });

    expect(s.snapshots.retention.save(disk.poolId, policy(10, 4, 6, 2), {}).disk).toEqual(policy(10, 4, 6, 2));
    expect(() => s.snapshots.retention.save(disk.poolId, policy(10, 4, 6, 1), {})).toThrow(
      expect.objectContaining({ code: "confirmation-required" }),
    );
    expect(s.snapshots.retention.get(disk.poolId).disk).toEqual(policy(10, 4, 6, 2));
    s.snapshots.retention.save(disk.poolId, policy(1), { confirmLowering: true });
    expect(s.snapshots.retention.get(disk.poolId).disk).toEqual(policy(1));
    expect(() => s.snapshots.retention.save(disk.poolId, policy(0), { confirmLowering: true })).toThrow(/At least one count/);
    expect(() => s.snapshots.retention.save("nope", DEFAULT_RETENTION, {})).toThrow(expect.objectContaining({ code: "not-found" }));
    expect(await s.names(disk.poolName)).toEqual(["notlost-auto-20260101T000000Z"]);
    expect(s.h.client.callsTo("zfs.destroySnapshots")).toEqual([]);
  });

  it("saves a dataset's own policy, compares its effective policy before and after, and sets it back to its parent's", async () => {
    const disk = await nestedDisk();
    const pool = disk.poolName;

    // From the disk's 7/4/6/0 to 10/4/6/0: nothing goes down.
    await expect(s.snapshots.retention.saveDataset(disk.poolId, `${pool}/data`, policy(10, 4, 6), {})).resolves.toEqual({
      disk: DEFAULT_RETENTION,
      datasets: [{ path: "data", policy: policy(10, 4, 6) }],
    });
    // `data/child` inherits 10 days; its own 9 lowers it.
    await expect(s.snapshots.retention.saveDataset(disk.poolId, `${pool}/data/child`, policy(9, 4, 6), {})).rejects.toMatchObject({
      code: "confirmation-required",
    });
    await s.snapshots.retention.saveDataset(disk.poolId, `${pool}/data/child`, policy(9, 4, 6), { confirmLowering: true });
    // Back to the disk's 7 days lowers `data`.
    await expect(s.snapshots.retention.saveDataset(disk.poolId, `${pool}/data`, null, {})).rejects.toMatchObject({
      code: "confirmation-required",
    });
    const settings = await s.snapshots.retention.saveDataset(disk.poolId, `${pool}/data`, null, { confirmLowering: true });
    expect(settings.datasets).toEqual([{ path: "data/child", policy: policy(9, 4, 6) }]);

    await expect(s.snapshots.retention.saveDataset(disk.poolId, pool, policy(1), {})).rejects.toMatchObject({ code: "root-dataset" });
    await expect(s.snapshots.retention.saveDataset(disk.poolId, `${pool}/nope`, policy(1), {})).rejects.toMatchObject({
      code: "dataset-not-found",
    });
    const asleep = s.h.add();
    await expect(s.snapshots.retention.saveDataset(asleep.poolId, `${asleep.poolName}/data`, policy(1), {})).rejects.toMatchObject({
      code: "asleep",
    });
  });

  it("ignores a stored policy of a dataset that doesn't exist, and applies it again when the dataset comes back", async () => {
    const disk = await s.awakeDisk();
    const pool = disk.poolName;
    saveDatasetRetention(s.h.database.db, disk.poolId, "data/gone", policy(30), new Date().toISOString());
    saveDatasetRetention(s.h.database.db, disk.poolId, "dat", policy(40), new Date().toISOString());

    const retentionOf = async (name: string) =>
      (await s.snapshots.listDatasets(disk.poolId)).find((dataset) => dataset.name === name)?.retention;
    expect(await retentionOf(`${pool}/data`)).toEqual({ source: "pool", from: null, policy: DEFAULT_RETENTION });
    expect(s.snapshots.retention.get(disk.poolId).datasets.map((dataset) => dataset.path)).toEqual(["dat", "data/gone"]);

    s.h.zfsHost.addDataset(pool, { name: "data/gone" });
    s.h.zfsHost.addDataset(pool, { name: "data/gone/below" });
    expect(await retentionOf(`${pool}/data/gone`)).toEqual({ source: "own", from: `${pool}/data/gone`, policy: policy(30) });
    expect(await retentionOf(`${pool}/data/gone/below`)).toEqual({ source: "parent", from: `${pool}/data/gone`, policy: policy(30) });
  });

  it("previews what the next prune would remove in the edited dataset and those inheriting from it, and is unavailable asleep", async () => {
    const asleep = s.h.add();
    const disk = await nestedDisk();
    const pool = disk.poolName;
    s.seedOn([pool, `${pool}/data`, `${pool}/data/child`, `${pool}/database`], ...autos("20260308", "20260309"));
    s.seedOn([`${pool}/data`], { name: "notlost-auto-20260307T120000Z", createdAt: "2026-03-07T12:00:00Z", usedBytes: 5, label: "old" });

    await expect(s.snapshots.retention.preview(asleep.poolId, { policy: DEFAULT_RETENTION })).resolves.toEqual({ available: false });
    await expect(s.snapshots.retention.preview("nope", { policy: DEFAULT_RETENTION })).rejects.toMatchObject({ code: "not-found" });
    await expect(s.snapshots.retention.preview(disk.poolId, { policy: DEFAULT_RETENTION })).resolves.toEqual({
      available: true,
      wouldRemove: [],
      reclaimBytes: 0,
    });
    expect(s.h.client.callsTo("zfs.destroySnapshots")).toEqual([]);

    const preview = await s.snapshots.retention.preview(disk.poolId, { dataset: `${pool}/data`, policy: policy(1) });
    expect(preview).toEqual({
      available: true,
      wouldRemove: [
        {
          dataset: `${pool}/data`,
          name: "notlost-auto-20260307T120000Z",
          label: "old",
          createdAt: "2026-03-07T12:00:00.000Z",
          usedBytes: 5,
        },
        {
          dataset: `${pool}/data`,
          name: "notlost-auto-20260308T120000Z",
          label: null,
          createdAt: "2026-03-08T12:00:00.000Z",
          usedBytes: 1,
        },
        {
          dataset: `${pool}/data/child`,
          name: "notlost-auto-20260308T120000Z",
          label: null,
          createdAt: "2026-03-08T12:00:00.000Z",
          usedBytes: 1,
        },
      ],
      reclaimBytes: 7,
    });

    // With its own policy, `data/child` no longer follows `data`'s.
    await s.snapshots.retention.saveDataset(disk.poolId, `${pool}/data/child`, policy(7, 4, 6), {});
    const own = await s.snapshots.retention.preview(disk.poolId, { dataset: `${pool}/data`, policy: policy(1) });
    expect(own.available && own.wouldRemove.map((item) => item.dataset)).toEqual([`${pool}/data`, `${pool}/data`]);
    // The disk's policy reaches every dataset without one of its own up its path.
    const whole = await s.snapshots.retention.preview(disk.poolId, { policy: policy(1) });
    expect(whole.available && [...new Set(whole.wouldRemove.map((item) => item.dataset))].toSorted()).toEqual([
      pool,
      `${pool}/data`,
      `${pool}/database`,
    ]);
    await expect(s.snapshots.retention.preview(disk.poolId, { policy: null })).rejects.toMatchObject({ code: "root-dataset" });
    expect(await s.names(pool)).toHaveLength(3);
  });
});
