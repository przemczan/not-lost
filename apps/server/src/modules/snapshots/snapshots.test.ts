import { DEFAULT_RETENTION } from "@notlost/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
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

describe("the snapshot list", () => {
  it("groups the datasets' snapshots by name, with sums, kinds, protection, viewing and actions, newest first", async () => {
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
    const stop = s.snapshots.registerViewedProvider((diskId) =>
      diskId === disk.id ? new Set(["notlost-auto-20260304T120000Z"]) : new Set<string>(),
    );

    const { snapshots } = await s.snapshots.list(disk.id);

    expect(snapshots.map(({ name, kind, protection, beingViewed, actions }) => ({ name, kind, protection, beingViewed, actions }))).toEqual(
      [
        { name: "notlost-manual-20260309T120000Z", kind: "manual", protection: "protected", beingViewed: false, actions: ["unprotect"] },
        {
          name: "notlost-auto-20260308T120000Z",
          kind: "automatic",
          protection: "none",
          beingViewed: false,
          actions: ["protect", "remove"],
        },
        { name: "notlost-auto-2026", kind: "other", protection: "none", beingViewed: false, actions: [] },
        { name: "autosnap_2026-03-06_daily", kind: "other", protection: "other-tag", beingViewed: false, actions: [] },
        { name: "notlost-auto-20260305T120000Z", kind: "automatic", protection: "other-tag", beingViewed: false, actions: [] },
        { name: "notlost-auto-20260304T120000Z", kind: "automatic", protection: "none", beingViewed: true, actions: ["protect"] },
      ],
    );
    expect(snapshots[0]).toMatchObject({
      label: "Before upgrade",
      createdAt: "2026-03-09T12:00:00.000Z",
      usedBytes: 10,
      referencedBytes: 10,
    });
    expect(snapshots[1]).toMatchObject({ label: null, usedBytes: 20 });
    // Only the held ones are asked for their holds.
    expect(s.h.client.callsTo("zfs.listHolds")).toHaveLength(3);

    stop();
    const after = await s.snapshots.list(disk.id);
    expect(after.snapshots.at(-1)).toMatchObject({ beingViewed: false, actions: ["protect", "remove"] });
  });

  it("refuses an unknown disk, a sleeping one and an unplugged one", async () => {
    const asleep = s.h.add();
    const unplugged = s.h.add({ plugged: false });
    await s.h.disks.ready;

    await expect(s.snapshots.list("nope")).rejects.toMatchObject({ code: "not-found" });
    await expect(s.snapshots.list(asleep.id)).rejects.toMatchObject({ code: "asleep" });
    await expect(s.snapshots.list(unplugged.id)).rejects.toMatchObject({ code: "asleep" });
    expect(s.h.client.callsTo("zfs.listSnapshots")).toEqual([]);
  });
});

describe("a manual snapshot", () => {
  it("is named by the UTC time, with a trimmed label, and comes back as a summary", async () => {
    const disk = await s.awakeDisk();

    const created = await s.snapshots.create(disk.id, { label: "  Before upgrade  " });
    expect(created).toMatchObject({
      name: "notlost-manual-20260310T120000Z",
      kind: "manual",
      label: "Before upgrade",
      createdAt: NOW,
      protection: "none",
      actions: ["protect", "remove"],
    });

    await tick(1000);
    const blank = await s.snapshots.create(disk.id, { label: "   " });
    expect(blank).toMatchObject({ name: "notlost-manual-20260310T120001Z", label: null });
    expect(s.h.client.callsTo("zfs.snapshot")[1]).not.toContain("label");
    expect(s.h.audit).toEqual([]);
  });

  it("refuses a label the contract would refuse", async () => {
    const disk = await s.awakeDisk();
    await expect(s.snapshots.create(disk.id, { label: "a".repeat(201) })).rejects.toThrow(/200/);
    await expect(s.snapshots.create(disk.id, { label: "bad\u0007bell" })).rejects.toThrow(/control characters/);
    expect(s.h.client.callsTo("zfs.snapshot")).toEqual([]);
  });

  it("needs the disk awake, and treats a pool gone since as asleep", async () => {
    const asleep = s.h.add();
    const disk = await s.awakeDisk();
    await expect(s.snapshots.create(asleep.id, {})).rejects.toMatchObject({ code: "asleep" });

    // Exported behind the server's back: the next presence pass hasn't seen it yet.
    await s.h.zfs.exportPool(disk.poolName);
    expect(s.h.disks.state(disk.id).poolImported).toBe(true);
    await expect(s.snapshots.create(disk.id, {})).rejects.toMatchObject({ code: "asleep" });
    s.h.client.failNext("zfs.listSnapshots", new HelperError("NotFound", `Pool ${disk.poolName} is not imported.`));
    await expect(s.snapshots.list(disk.id)).rejects.toMatchObject({ code: "asleep" });
  });

  it("answers disk-busy, zfs-failed and helper-unavailable", async () => {
    const disk = await s.awakeDisk();

    s.h.client.failNext("zfs.snapshot", new HelperError("Busy", `Pool ${disk.poolName} is in use.`));
    await expect(s.snapshots.create(disk.id, {})).rejects.toMatchObject({ code: "disk-busy" });

    await s.snapshots.create(disk.id, {});
    await expect(s.snapshots.create(disk.id, {})).rejects.toMatchObject({
      code: "zfs-failed",
      message: expect.stringContaining("dataset already exists"),
    });
    // A missing snapshot of an imported pool is not a pool gone.
    s.h.client.failNext("zfs.listHolds", new HelperError("NotFound", `Snapshot ${disk.poolName}@x does not exist.`));
    s.seed(disk.poolName, { name: "notlost-auto-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z", holds: ["notlost"] });
    await expect(s.snapshots.list(disk.id)).rejects.toMatchObject({ code: "zfs-failed" });

    s.h.client.setUnavailable(true);
    await expect(s.snapshots.list(disk.id)).rejects.toMatchObject({ code: "helper-unavailable" });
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
    { name: "autosnap_2026-03-07_daily", createdAt: "2026-03-07T00:00:00Z" },
    { name: "notlost-old", createdAt: "2026-03-07T00:00:00Z" },
  );
  s.h.zfs.addClone(`${disk.poolName}/data@notlost-auto-20260306T000000Z`, `${disk.poolName}/restore`);
  s.snapshots.registerViewedProvider(() => new Set(["notlost-auto-20260305T000000Z"]));
  return disk;
}

describe("removal", () => {
  const asked = [
    "notlost-auto-20260301T000000Z",
    "notlost-manual-20260302T000000Z",
    "notlost-auto-20260301T000000Z",
    "notlost-auto-20260399T000000Z",
    "autosnap_2026-03-07_daily",
    "notlost-old",
    "notlost-auto-20260303T000000Z",
    "notlost-auto-20260304T000000Z",
    "notlost-auto-20260305T000000Z",
    "notlost-auto-20260306T000000Z",
  ];

  it("previews the total and every refusal, changing nothing", async () => {
    const disk = await seeded();

    const preview = await s.snapshots.previewRemoval(disk.id, asked);

    expect(preview.removable).toEqual([
      {
        name: "notlost-auto-20260301T000000Z",
        candidates: [`${disk.poolName}@notlost-auto-20260301T000000Z`, `${disk.poolName}/data@notlost-auto-20260301T000000Z`],
        reclaimBytes: 200,
      },
      {
        name: "notlost-manual-20260302T000000Z",
        candidates: [`${disk.poolName}@notlost-manual-20260302T000000Z`, `${disk.poolName}/data@notlost-manual-20260302T000000Z`],
        reclaimBytes: 100,
      },
    ]);
    expect(preview.totalReclaimBytes).toBe(300);
    expect(preview.refused.map(({ name, reason }) => [name, reason])).toEqual([
      ["notlost-auto-20260399T000000Z", "not-found"],
      ["autosnap_2026-03-07_daily", "not-notlost"],
      ["notlost-old", "not-notlost"],
      ["notlost-auto-20260303T000000Z", "protected"],
      ["notlost-auto-20260304T000000Z", "protected"],
      ["notlost-auto-20260305T000000Z", "being-viewed"],
      ["notlost-auto-20260306T000000Z", "zfs-refused"],
    ]);
    expect(preview.refused.at(-1)?.message).toContain("dependent clones");
    // Only the names that passed the server's checks reach the dry run.
    expect(s.h.client.callsTo("zfs.destroySnapshots")).toHaveLength(1);
    expect(s.h.client.callsTo("zfs.destroySnapshots")[0]).not.toContain("notlost-auto-20260303T000000Z");
    expect(await s.names(disk.poolName)).toHaveLength(8);
    expect(s.h.audit).toEqual([]);
  });

  it("has a total of 0 when nothing can go, without a dry run", async () => {
    const disk = await seeded();
    await expect(s.snapshots.previewRemoval(disk.id, ["notlost-auto-20260303T000000Z"])).resolves.toMatchObject({
      removable: [],
      totalReclaimBytes: 0,
    });
    expect(s.h.client.callsTo("zfs.destroySnapshots")).toEqual([]);
  });

  it("checks again on the server, destroys one at a time and writes one audit entry", async () => {
    const disk = await seeded();

    const results = await s.snapshots.remove(disk.id, asked);

    expect(results.map(({ name, ok }) => [name, ok])).toEqual([
      ["notlost-auto-20260301T000000Z", true],
      ["notlost-manual-20260302T000000Z", true],
      ["notlost-auto-20260399T000000Z", false],
      ["autosnap_2026-03-07_daily", false],
      ["notlost-old", false],
      ["notlost-auto-20260303T000000Z", false],
      ["notlost-auto-20260304T000000Z", false],
      ["notlost-auto-20260305T000000Z", false],
      ["notlost-auto-20260306T000000Z", false],
    ]);
    expect(results[5]?.message).toMatch(/protected/);
    expect(results[7]?.message).toMatch(/Browse/);
    expect(results[8]?.message).toContain("dependent clones");
    expect(s.h.client.callsTo("zfs.destroySnapshots").map((call) => JSON.parse(call.slice(call.indexOf(" ") + 1)))).toEqual([
      { pool: disk.poolName, names: ["notlost-auto-20260301T000000Z"], dryRun: false },
      { pool: disk.poolName, names: ["notlost-manual-20260302T000000Z"], dryRun: false },
      { pool: disk.poolName, names: ["notlost-auto-20260306T000000Z"], dryRun: false },
    ]);
    expect(await s.names(disk.poolName)).not.toContain("notlost-auto-20260301T000000Z");
    expect(s.h.audit).toEqual([
      {
        action: "snapshot-remove",
        disk: { id: disk.id, name: `Disk ${disk.id}` },
        result: "failed",
        detail: expect.stringContaining("notlost-auto-20260301T000000Z: removed"),
      },
    ]);
  });

  it("audits a removal that all went well as succeeded", async () => {
    const disk = await seeded();
    await s.snapshots.remove(disk.id, ["notlost-auto-20260301T000000Z"]);
    expect(s.h.audit).toMatchObject([{ action: "snapshot-remove", result: "succeeded" }]);
  });
});

describe("protection", () => {
  it("protects and unprotects NotLost's snapshots, with ZFS's message for a tag it doesn't own", async () => {
    const disk = await s.awakeDisk();
    s.seed(
      disk.poolName,
      { name: "notlost-auto-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z" },
      { name: "notlost-manual-20260302T000000Z", createdAt: "2026-03-02T00:00:00Z", holds: ["zrepl"] },
      { name: "autosnap_2026-03-03_daily", createdAt: "2026-03-03T00:00:00Z" },
    );

    const protectedNow = await s.snapshots.protect(disk.id, ["notlost-auto-20260301T000000Z", "autosnap_2026-03-03_daily", "notlost-x"]);
    expect(protectedNow).toEqual([
      { name: "notlost-auto-20260301T000000Z", ok: true, message: null },
      { name: "autosnap_2026-03-03_daily", ok: false, message: expect.stringContaining("own snapshots") },
      { name: "notlost-x", ok: false, message: expect.stringContaining("no such snapshot") },
    ]);
    expect((await s.snapshots.list(disk.id)).snapshots.find((one) => one.name === "notlost-auto-20260301T000000Z")).toMatchObject({
      protection: "protected",
      actions: ["unprotect"],
    });

    const released = await s.snapshots.unprotect(disk.id, ["notlost-auto-20260301T000000Z", "notlost-manual-20260302T000000Z"]);
    expect(released).toEqual([
      { name: "notlost-auto-20260301T000000Z", ok: true, message: null },
      { name: "notlost-manual-20260302T000000Z", ok: false, message: expect.stringContaining("no such tag") },
    ]);
    expect(s.h.audit).toMatchObject([
      { action: "snapshot-protect", result: "failed", disk: { id: disk.id } },
      { action: "snapshot-unprotect", result: "failed", disk: { id: disk.id } },
    ]);
  });

  it("stops at a busy helper with disk-busy, auditing what was done", async () => {
    const disk = await s.awakeDisk();
    s.seed(
      disk.poolName,
      { name: "notlost-auto-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z" },
      { name: "notlost-auto-20260302T000000Z", createdAt: "2026-03-02T00:00:00Z" },
    );
    const call = s.h.client.call.bind(s.h.client);
    let holds = 0;
    vi.spyOn(s.h.client, "call").mockImplementation(async (operation, args, options) => {
      if (operation === "zfs.hold" && ++holds === 2) throw new HelperError("Busy", "Pool is in use.");
      return call(operation, args, options);
    });

    await expect(s.snapshots.protect(disk.id, ["notlost-auto-20260301T000000Z", "notlost-auto-20260302T000000Z"])).rejects.toMatchObject({
      code: "disk-busy",
    });
    expect(s.h.audit).toMatchObject([{ action: "snapshot-protect", result: "failed", detail: expect.stringContaining("Stopped") }]);
  });
});

describe("the after-run hook", () => {
  it("takes an automatic snapshot and prunes by the disk's retention", async () => {
    const disk = await s.awakeDisk();
    s.seed(
      disk.poolName,
      { name: "notlost-auto-20260308T120000Z", createdAt: "2026-03-08T12:00:00Z", usedBytes: 3 },
      { name: "notlost-auto-20260309T120000Z", createdAt: "2026-03-09T12:00:00Z", usedBytes: 4 },
      { name: "notlost-manual-20260301T000000Z", createdAt: "2026-03-01T00:00:00Z" },
    );
    s.snapshots.retention.save(disk.id, { days: 1, weeks: 0, months: 0 }, { confirmLowering: true });

    const { outcome, log } = await s.runHook(disk);

    expect(outcome).toEqual({ snapshotName: "notlost-auto-20260310T120000Z" });
    expect(log[0]).toBe("step snapshot");
    expect(log).toContain("step pruning");
    expect(log).toContain("info Pruning 2 snapshots, freeing 14 bytes: notlost-auto-20260308T120000Z, notlost-auto-20260309T120000Z.");
    expect(await s.names(disk.poolName)).toEqual(["notlost-manual-20260301T000000Z", "notlost-auto-20260310T120000Z"]);
    expect(s.h.audit).toMatchObject([{ action: "snapshot-prune", result: "succeeded", disk: { id: disk.id } }]);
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
      outcome: { snapshotName: "notlost-auto-20260310T120000Z", warning: { code: "prune-cancelled" } },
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
    const manual = s.snapshots.create(disk.id, { label: "By hand" });
    await tick(0);
    expect(s.trace).toEqual(["start zfs.snapshot"]);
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
    await s.snapshots.create(disk.id, {});
    await tick(TEN_MINUTES - 1000);
    await s.snapshots.retention.preview(disk.id, DEFAULT_RETENTION);
    await tick(TEN_MINUTES - 1000);
    expect(s.h.disks.state(disk.id).power).toBe("awake");

    await tick(1000);
    await tick(0);
    expect(s.h.disks.state(disk.id).power).toBe("asleep");
  });

  it("is never taken by one", async () => {
    const disk = await s.awakeDisk();
    await s.snapshots.create(disk.id, {});
    await s.snapshots.list(disk.id);
    expect(s.h.disks.state(disk.id).leases.map((lease) => lease.kind)).not.toContain("hand");
  });
});

describe("retention", () => {
  it("defaults to 7 days, 4 weeks and 6 months, and works while the disk is asleep", async () => {
    const disk = s.h.add();
    await s.h.disks.ready;
    expect(s.snapshots.retention.get(disk.id)).toEqual(DEFAULT_RETENTION);
    expect(() => s.snapshots.retention.get("nope")).toThrow(expect.objectContaining({ code: "not-found" }));
  });

  it("asks for confirmation when a count goes down, and destroys nothing on save", async () => {
    const disk = await s.awakeDisk();
    s.seed(disk.poolName, { name: "notlost-auto-20260101T000000Z", createdAt: "2026-01-01T00:00:00Z" });

    expect(s.snapshots.retention.save(disk.id, { days: 10, weeks: 4, months: 6 }, {})).toEqual({ days: 10, weeks: 4, months: 6 });
    expect(() => s.snapshots.retention.save(disk.id, { days: 10, weeks: 4, months: 0 }, {})).toThrow(
      expect.objectContaining({ code: "confirmation-required" }),
    );
    expect(s.snapshots.retention.get(disk.id)).toEqual({ days: 10, weeks: 4, months: 6 });
    s.snapshots.retention.save(disk.id, { days: 1, weeks: 0, months: 0 }, { confirmLowering: true });
    expect(s.snapshots.retention.get(disk.id)).toEqual({ days: 1, weeks: 0, months: 0 });
    expect(() => s.snapshots.retention.save(disk.id, { days: 0, weeks: 0, months: 0 }, { confirmLowering: true })).toThrow(
      /At least one count/,
    );
    expect(() => s.snapshots.retention.save("nope", DEFAULT_RETENTION, {})).toThrow(expect.objectContaining({ code: "not-found" }));
    expect(await s.names(disk.poolName)).toEqual(["notlost-auto-20260101T000000Z"]);
    expect(s.h.client.callsTo("zfs.destroySnapshots")).toEqual([]);
  });

  it("previews what the next prune would remove, and is unavailable while the disk sleeps", async () => {
    const asleep = s.h.add();
    const disk = await s.awakeDisk();
    s.seed(
      disk.poolName,
      { name: "notlost-auto-20260308T120000Z", createdAt: "2026-03-08T12:00:00Z", usedBytes: 3, label: "old" },
      { name: "notlost-auto-20260309T120000Z", createdAt: "2026-03-09T12:00:00Z", usedBytes: 4 },
      { name: "notlost-auto-20260310T110000Z", createdAt: "2026-03-10T11:00:00Z", usedBytes: 5 },
    );

    await expect(s.snapshots.retention.preview(asleep.id, DEFAULT_RETENTION)).resolves.toEqual({ available: false });
    await expect(s.snapshots.retention.preview("nope", DEFAULT_RETENTION)).rejects.toMatchObject({ code: "not-found" });
    await expect(s.snapshots.retention.preview(disk.id, DEFAULT_RETENTION)).resolves.toEqual({
      available: true,
      wouldRemove: [],
      reclaimBytes: 0,
    });
    expect(s.h.client.callsTo("zfs.destroySnapshots")).toEqual([]);

    await expect(s.snapshots.retention.preview(disk.id, { days: 1, weeks: 0, months: 0 })).resolves.toEqual({
      available: true,
      wouldRemove: [
        { name: "notlost-auto-20260308T120000Z", label: "old", createdAt: "2026-03-08T12:00:00.000Z", usedBytes: 6 },
        { name: "notlost-auto-20260309T120000Z", label: null, createdAt: "2026-03-09T12:00:00.000Z", usedBytes: 8 },
      ],
      reclaimBytes: 14,
    });
    expect(await s.names(disk.poolName)).toHaveLength(3);
  });
});
