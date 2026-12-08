import { insertPool, setDiskProblem } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiskHarness, type KnownDisk } from "./test-kit.ts";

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

/** A second Single Pool on the same Disk, on a Partition of its own, imported or not. */
function secondPool(disk: KnownDisk, options: { readonly imported: boolean }): string {
  const poolId = `second-${disk.id}`;
  h.zfsHost.addPool({ name: `second${disk.id}`, guid: `9${disk.guid}`, imported: options.imported, devices: disk.blockDevices });
  insertPool(
    h.database.db,
    { id: poolId, name: `second${disk.id}`, guid: `9${disk.guid}`, layout: "single" },
    [{ diskId: disk.id, vdevGuid: null, partitionUuid: null, wholeDisk: null }],
    new Date().toISOString(),
  );
  return poolId;
}

describe("a Disk and its Pool", () => {
  it("shows the Pool on the Disk and on its own", async () => {
    const disk = h.add({ imported: true, label: "Photos" });
    await h.disks.ready;

    const pool = h.disks.getPool(disk.poolId);
    expect(pool).toMatchObject({
      id: disk.poolId,
      name: disk.poolName,
      guid: disk.guid,
      layout: "single",
      state: "imported",
      members: [{ diskId: disk.id, diskLabel: "Photos", partitionUuid: null, wholeDisk: null }],
      problem: null,
      space: { sizeBytes: 1 << 30 },
      leases: [{ kind: "restart" }],
    });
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
    const disk = h.add({ hostMembers: [{ vdevGuid: "7001", disk: "sda", partitionUuid: "a1b2-c3", wholeDisk: false }] });
    await h.disks.ready;
    expect(h.members(disk.poolId)).toMatchObject([{ diskId: disk.id, vdevGuid: null, partitionUuid: null, wholeDisk: null }]);
    const release = h.client.hold("pool.import");

    const waking = h.disks.ensurePoolAwake(disk.poolId);
    await tick(0);
    expect(h.members(disk.poolId)).toMatchObject([{ vdevGuid: "7001", partitionUuid: "a1b2-c3", wholeDisk: false }]);
    release();

    await expect(waking).resolves.toMatchObject({ poolId: disk.poolId, poolName: disk.poolName });
    expect(h.disks.getPool(disk.poolId)?.members).toEqual([
      { diskId: disk.id, diskLabel: `Disk ${disk.id}`, partitionUuid: "a1b2-c3", wholeDisk: false },
    ]);
  });

  it("keeps the facts a member already has", async () => {
    const disk = h.add({ storedVdevGuid: "5005", hostMembers: [{ vdevGuid: "7001", disk: "sda", partitionUuid: null, wholeDisk: true }] });
    await h.disks.ready;

    await h.disks.ensurePoolAwake(disk.poolId);

    expect(h.members(disk.poolId)).toMatchObject([{ vdevGuid: "5005", wholeDisk: true }]);
  });

  it("gives a Pool of another layout the problem unsupported-layout and never imports it", async () => {
    const disk = h.add({
      hostLayout: "mirror",
      hostMembers: [
        { vdevGuid: "7001", disk: "sda", partitionUuid: null, wholeDisk: true },
        { vdevGuid: "7002", disk: "sdz", partitionUuid: null, wholeDisk: true },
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
    const other = secondPool(disk, { imported: false });
    await h.disks.ready;

    await h.disks.wakePool(disk.poolId);

    expect(h.client.callsTo("pool.import")).toEqual([`pool.import ${JSON.stringify({ guid: disk.guid })}`]);
    expect(h.disks.getPool(disk.poolId)).toMatchObject({ state: "imported", leases: [{ kind: "hand" }] });
    expect(h.disks.getPool(other)).toMatchObject({ state: "not-imported", leases: [] });
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", poolImported: true, leases: [{ kind: "hand" }] });
  });

  it("waking a Disk wakes its Pools", async () => {
    const disk = h.add();
    const other = secondPool(disk, { imported: false });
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
    const other = secondPool(disk, { imported: true });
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
    const other = secondPool(disk, { imported: true });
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
    const other = secondPool(disk, { imported: true });
    await h.disks.ready;
    h.disks.leases.acquireRun(other, { runId: "run-1", keepAwake: false });

    await expect(h.disks.sleep(disk.id)).rejects.toMatchObject({ code: "run-active" });
  });
});

describe("leases on Pools", () => {
  it("a Disk doesn't sleep while any Pool on it is leased", async () => {
    const disk = h.add({ imported: true });
    const other = secondPool(disk, { imported: true });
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
