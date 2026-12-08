import { eq, poolMembers, setDiskProblem, setPoolProblem } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiskHarness } from "./test-kit.ts";
import { runningScan } from "./testing.ts";

let h: DiskHarness;

const tick = async (milliseconds: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(milliseconds);
};

beforeEach(() => {
  vi.useFakeTimers();
  h = new DiskHarness();
});

afterEach(() => {
  h.disks.close();
  vi.useRealTimers();
});

describe("a Disk and its Pool", () => {
  it("shows the Pool on the Disk and on its own", async () => {
    const disk = h.add({ imported: true, label: "Photos" });
    await h.disks.ready;

    const detail = h.disks.getPool(disk.poolId);
    expect(detail).toMatchObject({
      id: disk.poolId,
      name: disk.poolName,
      guid: disk.guid,
      layout: "single",
      state: "imported",
      members: [{ diskId: disk.id, diskLabel: "Photos", partitionUuid: null, partitionNumber: null, wholeDisk: null }],
      problem: null,
      space: { sizeBytes: 1 << 30 },
      leases: [{ kind: "restart" }],
      scan: null,
      createdAt: h.poolRow(disk.poolId)?.createdAt,
      destroy: { blocked: null, jobCount: 0, disksForgotten: [{ id: disk.id, label: "Photos" }] },
    });
    const { createdAt: _createdAt, destroy: _destroy, ...pool } = detail ?? {};
    expect(h.disks.get(disk.id)).toMatchObject({ poolName: disk.poolName, poolGuid: disk.guid, pools: [pool] });
    expect(h.disks.list()[0]?.pools).toEqual([pool]);
    expect(h.disks.listPools()).toEqual([pool]);
    expect(h.disks.poolDiskIds(disk.poolId)).toEqual([disk.id]);
    expect(h.disks.getPool("nope")).toBeNull();
    expect(() => h.disks.poolDiskIds("nope")).toThrow(expect.objectContaining({ code: "unknown-pool" }));
  });
});

describe("the first wake of a Pool", () => {
  it("fills its member's unknown facts from the host before the import", async () => {
    const disk = h.add({
      hostMembers: [{ vdevGuid: "7001", disk: "sda", partitionUuid: "a1b2-c3", partitionNumber: 2, wholeDisk: false }],
    });
    await h.disks.ready;
    expect(h.members(disk.poolId)).toMatchObject([
      { diskId: disk.id, vdevGuid: null, partitionUuid: null, partitionNumber: null, wholeDisk: null },
    ]);
    const release = h.client.hold("pool.import");

    const waking = h.disks.ensurePoolAwake(disk.poolId);
    await tick(0);
    expect(h.members(disk.poolId)).toMatchObject([{ vdevGuid: "7001", partitionUuid: "a1b2-c3", partitionNumber: 2, wholeDisk: false }]);
    release();

    await expect(waking).resolves.toMatchObject({ poolId: disk.poolId, poolName: disk.poolName });
    expect(h.disks.getPool(disk.poolId)?.members).toEqual([
      {
        diskId: disk.id,
        diskLabel: `Disk ${disk.id}`,
        vdevGuid: "7001",
        partitionUuid: "a1b2-c3",
        partitionNumber: 2,
        wholeDisk: false,
        missingSince: null,
      },
    ]);
  });

  it("stops a Pool whose listed member isn't the stored one with unknown-member, keeping its facts", async () => {
    const disk = h.add({
      storedVdevGuid: "5005",
      hostMembers: [{ vdevGuid: "7001", disk: "sda", partitionUuid: null, partitionNumber: null, wholeDisk: true }],
    });
    await h.disks.ready;

    await expect(h.disks.ensurePoolAwake(disk.poolId)).rejects.toMatchObject({ code: "unknown-member" });

    expect(h.client.callsTo("pool.import")).toEqual([]);
    expect(h.members(disk.poolId)).toMatchObject([{ vdevGuid: "5005", wholeDisk: true }]);
    expect(h.poolRow(disk.poolId)).toMatchObject({ problemCode: "unknown-member" });
  });

  it("stops a Pool whose member is on a partition other than the stored one with unknown-member", async () => {
    const hostMember = { vdevGuid: "7001", disk: "sda", partitionUuid: "other-part", partitionNumber: 2, wholeDisk: false };
    const disk = h.add({ storedVdevGuid: "7001", hostMembers: [hostMember] });
    h.database.db.update(poolMembers).set({ partitionUuid: "a1b2-c3" }).where(eq(poolMembers.poolId, disk.poolId)).run();
    await h.disks.ready;

    await expect(h.disks.ensurePoolAwake(disk.poolId)).rejects.toMatchObject({ code: "unknown-member" });

    expect(h.client.callsTo("pool.import")).toEqual([]);
  });

  it("refreshes the partition number when a wake finds a different one", async () => {
    const hostMember = { vdevGuid: "7001", disk: "sda", partitionUuid: "a1b2-c3", partitionNumber: 3, wholeDisk: false };
    const disk = h.add({ storedVdevGuid: "7001", hostMembers: [hostMember] });
    await h.disks.ready;
    expect(h.members(disk.poolId)).toMatchObject([{ vdevGuid: "7001", partitionNumber: null }]);

    await h.disks.ensurePoolAwake(disk.poolId);

    expect(h.members(disk.poolId)).toMatchObject([{ vdevGuid: "7001", partitionNumber: 3 }]);
    expect(h.disks.getPool(disk.poolId)?.members).toMatchObject([{ partitionNumber: 3 }]);
  });

  it("gives a Pool of another layout the problem unsupported-layout and never imports it", async () => {
    const disk = h.add({
      hostLayout: "other",
      hostMembers: [
        { vdevGuid: "7001", disk: "sda", partitionUuid: null, partitionNumber: null, wholeDisk: true },
        { vdevGuid: "7002", disk: "sdz", partitionUuid: null, partitionNumber: null, wholeDisk: true },
      ],
    });
    await h.disks.ready;

    await expect(h.disks.ensurePoolAwake(disk.poolId)).rejects.toMatchObject({ code: "unsupported-layout" });

    expect(h.client.callsTo("pool.import")).toEqual([]);
    expect(h.client.callsTo("dataset.mount")).toEqual([]);
    expect(h.poolRow(disk.poolId)).toMatchObject({ problemCode: "unsupported-layout" });
    expect(h.row(disk.id)?.problemCode).toBeNull();
    expect(h.members(disk.poolId)).toMatchObject([{ vdevGuid: "7001" }]);
    expect(h.disks.getPool(disk.poolId)).toMatchObject({ state: "not-imported", problem: { code: "unsupported-layout" } });
    // The Disk shows its Pool's problem.
    expect(h.disks.state(disk.id).problem).toMatchObject({ code: "unsupported-layout" });
  });

  it("never mounts an imported Pool of another layout", async () => {
    const disk = h.add({ imported: true, hostLayout: "other", datasets: [{ name: "data" }] });
    await h.disks.ready;
    await h.zfsHost.fileSystem.unmountDataset(`${disk.poolName}/data`);

    await h.disks.wakePool(disk.poolId);

    expect(h.client.callsTo("dataset.mount")).toEqual([]);
    expect(h.poolRow(disk.poolId)?.problemCode).toBe("unsupported-layout");
  });
});

describe("the problem a Disk shows", () => {
  it("is the Pool's problem when the last wake failed on the Pool, not an older one of the Disk", async () => {
    const disk = h.add({ heldElsewhere: true });
    await h.disks.ready;
    setDiskProblem(h.database.db, disk.id, { code: "not-ready", message: "earlier", at: "2026-01-01T00:00:00.000Z" });

    await expect(h.disks.ensurePoolAwake(disk.poolId)).rejects.toMatchObject({ code: "pool-in-use-elsewhere" });

    expect(h.row(disk.id)?.problemCode).toBeNull();
    expect(h.disks.state(disk.id).problem).toMatchObject({ code: "pool-in-use-elsewhere" });
  });

  it("is cleared by a sleep, also of a Pool that was never imported", async () => {
    const disk = h.add({ heldElsewhere: true });
    await h.disks.ready;
    await expect(h.disks.ensurePoolAwake(disk.poolId)).rejects.toMatchObject({ code: "pool-in-use-elsewhere" });

    await h.disks.sleep(disk.id);

    expect(h.poolRow(disk.poolId)?.problemCode).toBeNull();
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", problem: null });
  });

  it("keeps an imported Pool of another layout out of use", async () => {
    const disk = h.add({ imported: true, hostLayout: "other" });
    await h.disks.ready;
    await h.disks.wakePool(disk.poolId);

    await expect(h.disks.ensurePoolAwake(disk.poolId)).rejects.toMatchObject({ code: "unsupported-layout" });
  });
});

describe("waking and sleeping a Pool", () => {
  it("imports only that Pool, and holds it by hand", async () => {
    const disk = h.add();
    const other = h.addPool(disk, { imported: false });
    await h.disks.ready;

    await h.disks.wakePool(disk.poolId);

    expect(h.client.callsTo("pool.import")).toEqual([`pool.import ${JSON.stringify({ guid: disk.guid })}`]);
    expect(h.disks.getPool(disk.poolId)).toMatchObject({ state: "imported", leases: [{ kind: "hand" }] });
    expect(h.disks.getPool(other)).toMatchObject({ state: "not-imported", leases: [] });
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", poolImported: true, leases: [{ kind: "hand" }] });
  });

  it("waking a Disk wakes its Pools", async () => {
    const disk = h.add();
    const other = h.addPool(disk, { imported: false });
    await h.disks.ready;

    await h.disks.wake(disk.id);

    expect(h.disks.getPool(disk.poolId)?.state).toBe("imported");
    expect(h.disks.getPool(other)?.state).toBe("imported");
  });

  it("sleeping a Pool exports it and sleeps its Disk", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;

    await h.disks.sleepPool(disk.poolId);

    expect(h.disks.getPool(disk.poolId)).toMatchObject({ state: "not-imported", leases: [] });
    expect(h.disks.state(disk.id).power).toBe("asleep");
  });

  it("sleeping a Pool keeps a Disk awake that another leased Pool holds", async () => {
    const disk = h.add({ imported: true });
    const other = h.addPool(disk, { imported: true });
    await h.disks.ready;
    h.disks.leases.acquireRun(other, { runId: "run-1", keepAwake: false });

    await h.disks.sleepPool(disk.poolId);

    expect(h.client.callsTo("pool.export")).toEqual([`pool.export ${JSON.stringify({ pool: disk.poolName })}`]);
    expect(h.client.callsTo("usb.unbind")).toEqual([]);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", poolImported: true });
  });

  it("refuses a Pool's sleep while a run holds it", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    h.disks.leases.acquireRun(disk.poolId, { runId: "run-1", keepAwake: false });

    await expect(h.disks.sleepPool(disk.poolId)).rejects.toMatchObject({ code: "run-active" });
    await expect(h.disks.sleepPool("nope")).rejects.toMatchObject({ code: "unknown-pool" });
  });

  it("sleeping a Disk exports each of its Pools first", async () => {
    const disk = h.add({ imported: true });
    const other = h.addPool(disk, { imported: true });
    await h.disks.ready;

    await h.disks.sleep(disk.id);

    expect(h.client.callsTo("pool.export")).toHaveLength(2);
    expect(h.disks.getPool(other)?.state).toBe("not-imported");
    const operations = h.client.calls.map((call) => call.split(" ", 1)[0]);
    expect(operations.lastIndexOf("pool.export")).toBeLessThan(operations.indexOf("usb.unbind"));
    expect(h.disks.state(disk.id).power).toBe("asleep");
  });

  it("refuses a Disk's sleep while any Pool on it has a run", async () => {
    const disk = h.add({ imported: true });
    const other = h.addPool(disk, { imported: true });
    await h.disks.ready;
    h.disks.leases.acquireRun(other, { runId: "run-1", keepAwake: false });

    await expect(h.disks.sleep(disk.id)).rejects.toMatchObject({ code: "run-active" });
  });
});

describe("a scrub or a resilver and a manual sleep", () => {
  it("refuses a sleep while a scrub runs, unless told to stop it", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    await h.disks.scrubPool(disk.poolId, "start");

    await expect(h.disks.sleepPool(disk.poolId)).rejects.toMatchObject({ code: "scrub-running" });
    await expect(h.disks.sleep(disk.id)).rejects.toMatchObject({ code: "scrub-running" });
    expect(h.client.callsTo("pool.export")).toEqual([]);

    await h.disks.sleepPool(disk.poolId, { stopScrub: true });

    const operations = h.client.calls.map((call) => call.split(" ", 1)[0]);
    expect(operations.lastIndexOf("pool.scrub")).toBeLessThan(operations.indexOf("pool.export"));
    expect(h.client.callsTo("pool.scrub").at(-1)).toContain('"action":"stop"');
    expect(h.disks.getPool(disk.poolId)).toMatchObject({ state: "not-imported", leases: [], scan: null });
    expect(h.disks.state(disk.id).power).toBe("asleep");
  });

  it("stops the scrub of each Pool when a Disk sleeps with stopScrub", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    await h.disks.scrubPool(disk.poolId, "start");

    await h.disks.sleep(disk.id, { stopScrub: true });

    expect(h.client.callsTo("pool.scrub")).toHaveLength(2);
    expect(h.disks.state(disk.id).power).toBe("asleep");
  });

  it("refuses a sleep during a resilver, even with stopScrub", async () => {
    const disk = h.add({ imported: true });
    h.client.setScan(disk.poolName, runningScan("resilver"));
    await h.disks.ready;
    await tick(0);

    await expect(h.disks.sleepPool(disk.poolId, { stopScrub: true })).rejects.toMatchObject({ code: "resilvering" });
    await expect(h.disks.sleep(disk.id, { stopScrub: true })).rejects.toMatchObject({ code: "resilvering" });
    expect(h.client.callsTo("pool.export")).toEqual([]);
  });
});

describe("exporting a Pool by hand", () => {
  it("is refused while a run, a browse, a scrub or a resilver uses it, or when it isn't imported", async () => {
    const asleep = h.add();
    const disk = h.add({ imported: true });
    const resilvering = h.add({ imported: true });
    h.client.setScan(resilvering.poolName, runningScan("resilver"));
    await h.disks.ready;
    await tick(0);

    const run = h.disks.leases.acquireRun(disk.poolId, { runId: "run-1", keepAwake: false });
    await expect(h.disks.exportPool(disk.poolId)).rejects.toMatchObject({ code: "run-active" });
    h.disks.leases.release(run);
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: () => undefined });
    await expect(h.disks.exportPool(disk.poolId)).rejects.toMatchObject({ code: "browse-open" });
    await h.disks.scrubPool(disk.poolId, "start");
    await expect(h.disks.exportPool(disk.poolId, { endBrowsing: true })).rejects.toMatchObject({ code: "scrub-running" });
    await expect(h.disks.exportPool(resilvering.poolId, { stopScrub: true })).rejects.toMatchObject({ code: "resilvering" });
    await expect(h.disks.exportPool(asleep.poolId)).rejects.toMatchObject({ code: "not-applicable" });
    await expect(h.disks.exportPool("nope")).rejects.toMatchObject({ code: "unknown-pool" });
    expect(h.client.callsTo("pool.export")).toEqual([]);
  });

  it("stops the scrub with stopScrub, ends browsing, and leaves a Disk awake whose setting says so", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    h.disks.updateSettings(disk.id, { sleepWhenIdle: false });
    const reasons: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => reasons.push(reason) });
    await h.disks.scrubPool(disk.poolId, "start");

    await h.disks.exportPool(disk.poolId, { endBrowsing: true, stopScrub: true });
    await tick(0);

    expect(reasons).toEqual(["sleep"]);
    expect(h.client.callsTo("pool.scrub").at(-1)).toContain('"action":"stop"');
    expect(h.disks.getPool(disk.poolId)).toMatchObject({ state: "not-imported", leases: [], scan: null });
    expect(h.client.callsTo("usb.unbind")).toEqual([]);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", poolImported: false });
  });

  it("sleeps the Disk afterwards when its setting says so", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;

    await h.disks.exportPool(disk.poolId);
    await tick(0);

    expect(h.client.callsTo("pool.export")).toHaveLength(1);
    expect(h.disks.state(disk.id).power).toBe("asleep");
  });

  it("keeps the Disk awake while another leased Pool holds it", async () => {
    const disk = h.add({ imported: true });
    const other = h.addPool(disk, { imported: true });
    await h.disks.ready;
    h.disks.leases.acquireRun(other, { runId: "run-1", keepAwake: false });

    await h.disks.exportPool(disk.poolId);
    await tick(0);

    expect(h.disks.getPool(disk.poolId)?.state).toBe("not-imported");
    expect(h.disks.getPool(other)?.state).toBe("imported");
    expect(h.client.callsTo("usb.unbind")).toEqual([]);
  });

  it("is imported again by Wake pool, whether its Disk stayed awake or slept", async () => {
    const awake = h.add({ imported: true });
    const asleep = h.add({ imported: true });
    await h.disks.ready;
    h.disks.updateSettings(awake.id, { sleepWhenIdle: false });
    await h.disks.exportPool(awake.poolId);
    await h.disks.exportPool(asleep.poolId);
    await tick(0);
    expect(h.disks.state(awake.id).power).toBe("awake");
    expect(h.disks.state(asleep.id).power).toBe("asleep");

    await h.disks.wakePool(awake.poolId);
    await h.disks.wakePool(asleep.poolId);

    expect(h.disks.getPool(awake.poolId)?.state).toBe("imported");
    expect(h.disks.getPool(asleep.poolId)?.state).toBe("imported");
    expect(h.client.callsTo("usb.bind")).toEqual([`usb.bind ${JSON.stringify({ busId: asleep.busId })}`]);
  });
});

describe("leases on Pools", () => {
  it("a Disk doesn't sleep while any Pool on it is leased", async () => {
    const disk = h.add({ imported: true });
    const other = h.addPool(disk, { imported: true });
    await h.disks.ready;
    const first = h.disks.leases.acquireRun(disk.poolId, { runId: "run-1", keepAwake: false });
    const second = h.disks.leases.acquireRun(other, { runId: "run-2", keepAwake: false });
    // The restart leases end; the runs hold the Pools.
    await tick(10 * 60_000);

    h.disks.leases.release(first);
    await tick(0);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", poolImported: true });
    expect(h.client.callsTo("usb.unbind")).toEqual([]);

    h.disks.leases.release(second);
    await tick(0);
    expect(h.disks.state(disk.id).power).toBe("asleep");
    expect(h.disks.getPool(disk.poolId)?.state).toBe("not-imported");
    expect(h.disks.getPool(other)?.state).toBe("not-imported");
  });

  it("refuses a lease on an unknown Pool", async () => {
    await h.disks.ready;

    expect(() => h.disks.leases.acquireRun("nope", { runId: "run-1", keepAwake: false })).toThrow(
      expect.objectContaining({ code: "unknown-pool" }),
    );
  });

  it("tells whether a Pool is waking, and requirePoolAwake never wakes it", async () => {
    const disk = h.add();
    await h.disks.ready;
    const release = h.client.hold("pool.import");

    expect(h.disks.isPoolWaking(disk.poolId)).toBe(false);
    const waking = h.disks.wakePool(disk.poolId);
    await tick(0);
    expect(h.disks.isPoolWaking(disk.poolId)).toBe(true);
    expect(() => h.disks.requirePoolAwake(disk.poolId)).toThrow(expect.objectContaining({ code: "asleep" }));

    release();
    await waking;
    expect(h.disks.isPoolWaking(disk.poolId)).toBe(false);
    expect(h.disks.requirePoolAwake(disk.poolId)).toEqual({
      poolId: disk.poolId,
      poolName: disk.poolName,
      poolGuid: disk.guid,
      locked: false,
    });
  });

  it("ends the Pool's browsing", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    const reasons: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => reasons.push(reason) });

    h.disks.endBrowsing(disk.poolId);

    expect(reasons).toEqual(["sleep"]);
  });
});

describe("the queues", () => {
  it("reads a Disk's health through its queue: a Pool's wake waits for a read that runs", async () => {
    const disk = h.add({ imported: true });
    const release = h.client.hold("disk.readHealth");
    await h.disks.ready;
    await h.zfsHost.fileSystem.exportPool(disk.poolName);
    await tick(5000);

    const waking = h.disks.ensurePoolAwake(disk.poolId);
    await tick(10_000);
    expect(h.client.callsTo("pool.import")).toEqual([]);

    release();
    await expect(waking).resolves.toMatchObject({ poolId: disk.poolId });
    expect(h.client.callsTo("pool.import")).toHaveLength(1);
  });
});

describe("a Disk with several Pools", () => {
  it("runs two wakes of its Pools one after the other, through the Disk's queue", async () => {
    const disk = h.add();
    const other = h.addPool(disk);
    await h.disks.ready;
    const release = h.client.hold("pool.import");

    const first = h.disks.wakePool(disk.poolId);
    const second = h.disks.wakePool(other);
    await tick(0);
    const firstImport = `pool.import ${JSON.stringify({ guid: disk.guid })}`;
    expect(h.client.callsTo("pool.import")).toEqual([firstImport]);
    // The second wake hasn't asked the helper anything yet: the first holds the Disk until its import is done.
    expect(h.client.calls.at(-1)).toBe(firstImport);

    release();
    await Promise.all([first, second]);

    const otherGuid = h.poolRow(other)?.guid;
    expect(h.client.callsTo("pool.import")).toEqual([firstImport, `pool.import ${JSON.stringify({ guid: otherGuid })}`]);
    // The first wake read its datasets to mount them before the second one imported.
    const firstMounting = h.client.calls.indexOf(`dataset.list ${JSON.stringify({ pool: disk.poolName })}`);
    expect(firstMounting).toBeGreaterThan(-1);
    expect(firstMounting).toBeLessThan(h.client.calls.lastIndexOf(`pool.import ${JSON.stringify({ guid: otherGuid })}`));
    expect(h.disks.getPool(disk.poolId)?.state).toBe("imported");
    expect(h.disks.getPool(other)?.state).toBe("imported");
  });

  it("fills each Pool's own member from the host on its first wake", async () => {
    const disk = h.add();
    const other = h.addPool(disk, { partitionNumber: 3 });
    await h.disks.ready;

    await h.disks.wakePool(other);

    expect(h.members(other)).toMatchObject([{ diskId: disk.id, partitionUuid: "part-3", partitionNumber: 3, wholeDisk: false }]);
    expect(h.members(disk.poolId)).toMatchObject([{ vdevGuid: null, partitionNumber: null }]);
  });

  it("shows its own problem first, else the first problem among its Pools", async () => {
    const disk = h.add({ imported: true });
    const other = h.addPool(disk, { imported: true });
    await h.disks.ready;
    const at = "2026-01-01T00:00:00.000Z";
    expect(h.disks.state(disk.id).problem).toBeNull();

    setPoolProblem(h.database.db, other, { code: "locked", message: "second pool", at });
    expect(h.disks.state(disk.id).problem).toEqual({ code: "locked", message: "second pool", at });

    // The Pools come by name, and the Disk's own Pool sorts first.
    setPoolProblem(h.database.db, disk.poolId, { code: "export-failed", message: "first pool", at });
    expect(h.disks.state(disk.id).problem).toEqual({ code: "export-failed", message: "first pool", at });

    setDiskProblem(h.database.db, disk.id, { code: "may-be-spinning", message: "the disk", at });
    expect(h.disks.state(disk.id).problem).toEqual({ code: "may-be-spinning", message: "the disk", at });
  });
});
