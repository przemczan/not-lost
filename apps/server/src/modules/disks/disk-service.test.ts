import { setDiskProblem, setPoolProblem } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { DiskHarness } from "./test-kit.ts";
import { DiskError } from "./types.ts";

let h: DiskHarness;

const tick = async (milliseconds: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(milliseconds);
};
const outcome = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => undefined,
    (error: unknown) => error,
  );
const TEN_MINUTES = 10 * 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  h = new DiskHarness();
});

afterEach(() => {
  h.disks.close();
  vi.useRealTimers();
});

async function ready(): Promise<void> {
  await h.disks.ready;
}

const operations = (): string[] => h.client.calls.map((call) => call.split(" ", 1)[0] ?? "");

describe("the presence poll", () => {
  it("derives asleep, awake, awake without its pool, and not found", async () => {
    const asleep = h.add();
    const awake = h.add({ imported: true });
    const bound = h.add({ bound: true });
    const gone = h.add({ plugged: false });
    await ready();

    expect(h.disks.state(asleep.id)).toMatchObject({ power: "asleep", poolImported: false, problem: null });
    expect(h.disks.state(awake.id)).toMatchObject({ power: "awake", poolImported: true });
    expect(h.disks.state(bound.id)).toMatchObject({ power: "awake", poolImported: false });
    expect(h.disks.state(gone.id)).toMatchObject({ power: "not-found", poolImported: false });
  });

  it("looks at the host every 5 seconds and never lists the importable pools", async () => {
    h.add();
    h.add({ imported: true });
    await ready();

    await tick(60_000);

    expect(h.client.callsTo("usb.list").length).toBeGreaterThanOrEqual(12);
    expect(h.client.callsTo("pool.listImported").length).toBeGreaterThanOrEqual(12);
    expect(h.client.callsTo("pool.listImportable")).toEqual([]);
  });

  it("saves the space of an imported pool and tells listeners when the state changes", async () => {
    const disk = h.add({ imported: true });
    const changes: string[] = [];
    h.disks.onStateChange((state) => changes.push(`${state.diskId}:${state.power}`));
    await ready();

    expect(h.disks.state(disk.id).space).toMatchObject({ sizeBytes: 1 << 30, allocatedBytes: 1 << 20 });
    expect(h.poolRow(disk.poolId)).toMatchObject({ sizeBytes: 1 << 30, allocatedBytes: 1 << 20 });
    expect(changes).toContain(`${disk.id}:awake`);
    // The first pass also reads the awake disk's health, which is one more change.
    await tick(0);
    expect(h.disks.state(disk.id).health).toMatchObject({ status: "good" });

    const before = changes.length;
    await tick(15_000);
    expect(changes.length).toBe(before);

    await h.zfsHost.fileSystem.exportPool(disk.poolName);
    await tick(5000);
    expect(changes.length).toBe(before + 1);
    expect(h.disks.state(disk.id).poolImported).toBe(false);
  });

  it("shows helper-unavailable without saving it, and recovers", async () => {
    const disk = h.add({ imported: true });
    await ready();

    h.client.setUnavailable(true);
    await tick(5000);
    expect(h.disks.state(disk.id).problem?.code).toBe("helper-unavailable");
    expect(h.row(disk.id)?.problemCode).toBeNull();

    h.client.setUnavailable(false);
    await tick(5000);
    expect(h.disks.state(disk.id).problem).toBeNull();
  });
});

describe("recognising a disk", () => {
  it("finds a disk with a serial on a new port", async () => {
    const disk = h.add({ busId: "2-1", serial: "S1" });
    h.usb.removeDevice("2-1");
    h.usb.addDevice({ busId: "3-4.2", vendor: "0781", product: "5583", serial: "S1", blockDevices: disk.blockDevices });
    await ready();

    expect(h.disks.state(disk.id).power).toBe("asleep");
    await h.disks.wake(disk.id);
    expect(h.row(disk.id)?.usbPort).toBe("3-4.2");
  });

  it("finds a disk without a serial by its port", async () => {
    const disk = h.add({ serial: "", busId: "2-1" });
    h.usb.addDevice({ busId: "2-2", vendor: "0781", product: "5583" });
    await ready();

    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", candidates: [], problem: null });
  });

  it("asks which disk when several fit, and saves the port the user confirms", async () => {
    const disk = h.add({ serial: "", busId: "2-1" });
    h.usb.removeDevice("2-1");
    h.usb.addDevice({ busId: "3-1", vendor: "0781", product: "5583" });
    h.usb.addDevice({ busId: "3-2", vendor: "0781", product: "5583" });
    await ready();

    const state = h.disks.state(disk.id);
    expect(state.problem?.code).toBe("which-disk");
    expect(state.candidates.map((candidate) => candidate.busId)).toEqual(["3-1", "3-2"]);
    expect(h.row(disk.id)?.problemCode).toBeNull();
    expect(await outcome(h.disks.ensurePoolAwake(disk.poolId))).toMatchObject({ code: "which-disk" });

    await expect(h.disks.confirmPort(disk.id, "9-9")).rejects.toMatchObject({ code: "not-applicable" });
    await h.disks.confirmPort(disk.id, "3-2");

    expect(h.row(disk.id)?.usbPort).toBe("3-2");
    expect(h.disks.state(disk.id)).toMatchObject({ problem: null, candidates: [] });
  });

  it("is not found when the disk is unplugged, and wake says so", async () => {
    const disk = h.add({ plugged: false });
    await ready();

    expect(h.disks.state(disk.id).power).toBe("not-found");
    expect(await outcome(h.disks.ensurePoolAwake(disk.poolId))).toMatchObject({ code: "not-found" });
    expect(h.row(disk.id)?.problemCode).toBe("not-found");

    h.usb.addDevice({ busId: "2-9", vendor: "0781", product: "5583", serial: h.row(disk.id)?.usbSerial ?? "" });
    await tick(5000);
    expect(h.row(disk.id)?.problemCode).toBeNull();
  });
});

describe("waking", () => {
  it("binds, polls for the pool every 2 seconds, imports and mounts", async () => {
    const disk = h.add({ poolPresent: false, datasets: [{ name: "data" }] });
    await ready();

    const awake = h.disks.ensurePoolAwake(disk.poolId);
    await tick(0);
    expect(h.disks.state(disk.id)).toMatchObject({
      power: "waking",
      progress: { kind: "waking", step: "waiting-for-pool", limitMs: 90_000 },
    });
    expect(await h.usb.status(disk.busId)).toBe("bound");
    expect(h.client.callsTo("pool.listImportable")).toHaveLength(1);

    await tick(2000);
    expect(h.client.callsTo("pool.listImportable")).toHaveLength(2);
    await tick(1999);
    expect(h.client.callsTo("pool.listImportable")).toHaveLength(2);
    disk.addPool();
    await tick(1);

    expect(await awake).toMatchObject({ poolId: disk.poolId, poolName: disk.poolName, poolGuid: disk.guid, locked: false });
    expect(h.client.callsTo("pool.listImportable")).toHaveLength(3);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", poolImported: true, progress: null, problem: null });
    expect(h.row(disk.id)).toMatchObject({ lastWokenAt: expect.any(String) });
    expect(h.poolRow(disk.poolId)).toMatchObject({ sizeBytes: 1 << 30 });
  });

  it("fails with not-ready after 90 seconds and leaves the disk bound with the problem saved", async () => {
    const disk = h.add({ poolPresent: false });
    await ready();

    const result = outcome(h.disks.ensurePoolAwake(disk.poolId));
    await tick(89_999);
    expect(h.disks.state(disk.id).power).toBe("waking");
    await tick(1);

    expect(await result).toMatchObject({ code: "not-ready" });
    expect(h.client.callsTo("pool.listImportable")).toHaveLength(46);
    expect(await h.usb.status(disk.busId)).toBe("bound");
    expect(h.row(disk.id)).toMatchObject({ problemCode: "not-ready" });
    expect(h.disks.state(disk.id).problem).toMatchObject({ code: "not-ready" });
  });

  it("goes straight to mounting when the pool is already imported", async () => {
    const disk = h.add({ imported: true, datasets: [{ name: "data" }] });
    await ready();
    await h.zfsHost.fileSystem.unmountDataset(`${disk.poolName}/data`);

    await h.disks.wake(disk.id);

    expect(operations()).not.toContain("usb.bind");
    expect(operations()).not.toContain("pool.listImportable");
    expect(operations()).not.toContain("pool.import");
    expect(h.client.callsTo("dataset.mount")).toEqual([`dataset.mount ${JSON.stringify({ dataset: `${disk.poolName}/data` })}`]);
  });

  it("never forces the import, and keeps the problem when ZFS refuses", async () => {
    const held = h.add({ heldElsewhere: true });
    const refused = h.add();
    await ready();

    expect(await outcome(h.disks.ensurePoolAwake(held.poolId))).toMatchObject({ code: "pool-in-use-elsewhere" });
    expect(h.poolRow(held.poolId)?.problemCode).toBe("pool-in-use-elsewhere");
    expect(h.row(held.id)?.problemCode).toBeNull();

    h.client.failNext("pool.import", new HelperError("PoolInUseElsewhere", "pool was previously in use from another system"));
    expect(await outcome(h.disks.ensurePoolAwake(refused.poolId))).toMatchObject({
      code: "pool-in-use-elsewhere",
      message: "pool was previously in use from another system",
    });
    expect(h.client.callsTo("pool.importForce")).toEqual([]);
  });

  it("mounts only this pool's datasets that can mount and are not encrypted", async () => {
    const disk = h.add({
      imported: true,
      datasets: [
        { name: "plain" },
        { name: "off", canMount: "off" },
        { name: "manual", canMount: "noauto" },
        { name: "secret", encrypted: true },
      ],
    });
    const other = h.add({ imported: true, datasets: [{ name: "plain" }] });
    await ready();
    await h.zfsHost.fileSystem.unmountDataset(`${disk.poolName}/plain`);
    await h.zfsHost.fileSystem.unmountDataset(`${disk.poolName}/secret`);
    await h.zfsHost.fileSystem.unmountDataset(`${other.poolName}/plain`);

    await h.disks.wake(disk.id);

    expect(h.client.callsTo("dataset.mount")).toEqual([`dataset.mount ${JSON.stringify({ dataset: `${disk.poolName}/plain` })}`]);
  });

  it("marks a disk with an encrypted dataset locked and keeps it awake", async () => {
    const disk = h.add({ imported: true, datasets: [{ name: "secret", encrypted: true }] });
    await ready();

    await h.disks.wake(disk.id);

    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", poolImported: true, problem: { code: "locked" } });
    expect(h.poolRow(disk.poolId)?.problemCode).toBe("locked");
    expect(h.disks.requirePoolAwake(disk.poolId)).toMatchObject({ locked: true });
    expect(await h.disks.ensurePoolAwake(disk.poolId)).toMatchObject({ locked: true });
  });

  it("wraps an unexpected error into the problem failed", async () => {
    const disk = h.add({ imported: true, datasets: [{ name: "data" }] });
    await ready();
    await h.zfsHost.fileSystem.unmountDataset(`${disk.poolName}/data`);
    h.client.failNext("dataset.mount", new Error("kaboom"));

    await h.disks.wake(disk.id);

    expect(h.poolRow(disk.poolId)).toMatchObject({ problemCode: "failed", problemMessage: "kaboom" });
    expect(h.disks.state(disk.id).problem).toMatchObject({ code: "failed", message: "kaboom" });
  });

  it("honours an abort signal and requireAwake never wakes", async () => {
    const disk = h.add({ poolPresent: false });
    await ready();
    const controller = new AbortController();

    const result = outcome(h.disks.ensurePoolAwake(disk.poolId, { signal: controller.signal }));
    controller.abort();

    expect(await result).toMatchObject({ code: "cancelled" });
    expect(() => h.disks.requirePoolAwake(h.add().poolId)).toThrow(DiskError);
    expect(() => h.disks.requirePoolAwake("nope")).toThrow(expect.objectContaining({ code: "unknown-pool" }));
  });
});

describe("sleeping", () => {
  it("unmounts deepest first, exports, spins down, unbinds and checks", async () => {
    const disk = h.add({ imported: true, datasets: [{ name: "a" }, { name: "a/b" }] });
    await ready();
    h.client.calls.length = 0;

    await h.disks.sleep(disk.id);

    const order = h.client.calls.filter((call) => /^(dataset\.unmount|pool\.export|usb\.spinDown|usb\.unbind|usb\.status)/.test(call));
    expect(order).toEqual([
      `dataset.unmount ${JSON.stringify({ dataset: `${disk.poolName}/a/b` })}`,
      `dataset.unmount ${JSON.stringify({ dataset: `${disk.poolName}/a` })}`,
      `dataset.unmount ${JSON.stringify({ dataset: disk.poolName })}`,
      `pool.export ${JSON.stringify({ pool: disk.poolName })}`,
      `usb.spinDown ${JSON.stringify({ busId: disk.busId })}`,
      `usb.unbind ${JSON.stringify({ busId: disk.busId })}`,
      `usb.status ${JSON.stringify({ busId: disk.busId })}`,
    ]);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", progress: null, problem: null });
    expect(await h.usb.status(disk.busId)).toBe("unbound");
    expect(h.usb.spunDown).toEqual(["sda"]);
  });

  it("only unbinds when the disk's spin-down setting is off", async () => {
    const disk = h.add({ imported: true });
    await ready();
    h.disks.updateSettings(disk.id, { spinDownOnSleep: false });

    await h.disks.sleep(disk.id);

    expect(h.client.callsTo("usb.spinDown")).toEqual([]);
    expect(h.usb.spunDown).toEqual([]);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", problem: null });
  });

  it("shows the spin-down step before powering the disk down", async () => {
    const disk = h.add({ imported: true });
    await ready();
    const release = h.client.hold("usb.spinDown");

    const sleeping = h.disks.sleep(disk.id);
    await tick(0);
    expect(h.disks.state(disk.id)).toMatchObject({ progress: { kind: "going-to-sleep", step: "spinning-down" } });

    release();
    await sleeping;
  });

  it("still unbinds when the spin-down fails, and says the disk may still be spinning", async () => {
    const disk = h.add({ imported: true });
    await ready();
    h.client.failNext("usb.spinDown", new HelperError("CommandFailed", "hdparm -y /dev/sda exited with 5"));

    await h.disks.sleep(disk.id);

    expect(await h.usb.status(disk.busId)).toBe("unbound");
    expect(h.row(disk.id)).toMatchObject({
      problemCode: "may-be-spinning",
      problemMessage: "The disk is asleep but may still be spinning: hdparm -y /dev/sda exited with 5",
    });
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", problem: { code: "may-be-spinning" } });
  });

  it("clears may-be-spinning once a sleep spins the disk down", async () => {
    const disk = h.add({ imported: true });
    await ready();
    setDiskProblem(h.database.db, disk.id, { code: "may-be-spinning", message: "earlier", at: "2026-01-01T00:00:00.000Z" });

    await h.disks.sleep(disk.id);

    expect(h.row(disk.id)).toMatchObject({ problemCode: null });
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", problem: null });
  });

  it("still unbinds when the disk has no block device to spin down", async () => {
    const disk = h.add({ imported: true, blockDevices: [] });
    await ready();

    await h.disks.sleep(disk.id);

    expect(await h.usb.status(disk.busId)).toBe("unbound");
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", problem: { code: "may-be-spinning" } });
  });

  it("stays awake as helper-unavailable when the helper goes away during the spin-down", async () => {
    const disk = h.add({ imported: true });
    await ready();
    h.client.failNext("usb.spinDown", new HelperUnavailable("gone"));

    await h.disks.sleep(disk.id);

    expect(h.client.callsTo("usb.unbind")).toEqual([]);
    expect(await h.usb.status(disk.busId)).toBe("bound");
  });

  it("shows each step while it goes", async () => {
    const disk = h.add({ imported: true });
    await ready();
    const release = h.client.hold("pool.export");

    const sleeping = h.disks.sleep(disk.id);
    await tick(0);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "going-to-sleep", progress: { kind: "going-to-sleep", step: "exporting" } });

    release();
    await sleeping;
  });

  it("stays bound and awake with the problem export-failed when the export fails", async () => {
    const disk = h.add({ imported: true });
    await ready();
    h.client.failNext("pool.export", new HelperError("CommandFailed", "pool is busy"));

    await h.disks.sleep(disk.id);

    expect(await h.usb.status(disk.busId)).toBe("bound");
    expect(h.client.callsTo("usb.unbind")).toEqual([]);
    expect(h.poolRow(disk.poolId)).toMatchObject({ problemCode: "export-failed", problemMessage: "pool is busy" });
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", problem: { code: "export-failed" } });
  });
});

describe("health", () => {
  const ONE_HOUR = 60 * 60_000;

  it("reads the health after a wake, without making the wake wait, and saves it", async () => {
    const disk = h.add();
    await ready();
    const changes: string[] = [];
    h.disks.onStateChange((state) => changes.push(state.health?.status ?? "none"));
    const release = h.client.hold("disk.readHealth");

    const awake = await h.disks.ensurePoolAwake(disk.poolId);

    expect(awake).toMatchObject({ poolName: disk.poolName });
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", health: null });
    await tick(0);
    expect(h.client.callsTo("disk.readHealth")).toEqual([`disk.readHealth ${JSON.stringify({ busId: disk.busId })}`]);
    release();
    await tick(0);

    expect(h.smart.reads).toEqual(["sda"]);
    expect(h.disks.state(disk.id).health).toEqual({
      status: "good",
      reasons: [],
      readAt: expect.any(String),
      unavailableReason: null,
      report: expect.objectContaining({ protocol: "ata", passed: true }),
    });
    expect(changes.at(-1)).toBe("good");
  });

  it("derives the status and reasons from the report it read", async () => {
    const disk = h.add();
    h.smart.setReport("sda", { reallocatedSectors: 12 });
    await ready();

    await h.disks.wake(disk.id);
    await tick(0);

    expect(h.disks.state(disk.id).health).toMatchObject({
      status: "warning",
      reasons: [{ code: "reallocated-sectors", message: "12 sectors went bad and were moved out of use." }],
    });
  });

  it("reads again while the disk stays awake once the last read is healthRefreshMs old, and not before", async () => {
    h.withTimings({ healthRefreshMs: 60_000 });
    h.add({ imported: true });
    await ready();
    await tick(0);
    expect(h.smart.reads).toHaveLength(1);

    await tick(55_000);
    expect(h.smart.reads).toHaveLength(1);
    await tick(10_000);
    expect(h.smart.reads).toHaveLength(2);
  });

  it("does not read again within the hour by default", async () => {
    // Polled each minute, as an hour of polls every 5 seconds takes seconds of real time.
    h.withTimings({ presenceIntervalMs: 60_000 });
    const disk = h.add({ imported: true });
    await ready();
    // Held by a run, so the disk stays awake past the restart lease.
    h.disks.leases.acquireRun(disk.poolId, { runId: "r1", keepAwake: false });
    await tick(0);

    await tick(ONE_HOUR - 10_000);
    expect(h.smart.reads).toHaveLength(1);
    await tick(10_000);
    expect(h.smart.reads).toHaveLength(2);
  });

  it("queues no second read while one is still running", async () => {
    h.withTimings({ healthRefreshMs: 1000 });
    h.add({ imported: true });
    const release = h.client.hold("disk.readHealth");
    await ready();

    await tick(30_000);
    expect(h.client.callsTo("disk.readHealth")).toHaveLength(1);

    release();
    await tick(0);
    expect(h.smart.reads).toHaveLength(1);
  });

  it("never reads a sleeping disk, and keeps the last health while it sleeps", async () => {
    h.withTimings({ healthRefreshMs: 60_000 });
    const sleeping = h.add();
    const disk = h.add({ imported: true });
    await ready();
    await tick(0);

    await h.disks.sleep(disk.id);
    await tick(2 * 60_000);

    expect(h.smart.reads).toEqual(["sdb"]);
    expect(h.disks.state(sleeping.id).health).toBeNull();
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", health: { status: "good" } });
  });

  it("lets a sleep wait for a read that runs, so the two never race", async () => {
    const disk = h.add({ imported: true });
    const release = h.client.hold("disk.readHealth");
    await ready();

    const sleeping = h.disks.sleep(disk.id);
    await tick(10_000);
    expect(h.client.callsTo("pool.export")).toEqual([]);

    release();
    await sleeping;
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", health: { status: "good" } });
  });

  it("saves unknown with the reason when the disk gives no SMART data", async () => {
    const disk = h.add();
    h.smart.setReading("sda", { kind: "unavailable", reason: "The USB adapter does not pass health data through." });
    await ready();

    await h.disks.wake(disk.id);
    await tick(0);

    expect(h.disks.state(disk.id)).toMatchObject({
      power: "awake",
      problem: null,
      health: { status: "unknown", reasons: [], unavailableReason: "The USB adapter does not pass health data through.", report: null },
    });
  });

  it("saves unknown when the read fails, and the wake still succeeds", async () => {
    const disk = h.add();
    h.smart.failures.failNext("read", new Error("smartctl timed out"));
    await ready();

    await expect(h.disks.ensurePoolAwake(disk.poolId)).resolves.toMatchObject({ poolName: disk.poolName });
    await tick(0);

    expect(h.disks.state(disk.id)).toMatchObject({
      power: "awake",
      problem: null,
      health: { status: "unknown", unavailableReason: "NotLost could not read the disk's health: smartctl timed out" },
    });
  });

  it("saves unknown when the helper goes away during the read", async () => {
    const disk = h.add();
    h.client.failNext("disk.readHealth", new HelperUnavailable("gone"));
    await ready();

    await h.disks.wake(disk.id);
    await tick(0);

    expect(h.disks.state(disk.id)).toMatchObject({
      power: "awake",
      problem: null,
      health: { status: "unknown", unavailableReason: "NotLost could not read the disk's health: The helper cannot be reached." },
    });
  });

  it("does not read after a wake that failed", async () => {
    const disk = h.add({ poolPresent: false });
    await ready();

    const waking = h.disks.wake(disk.id);
    await tick(90_000);
    await waking;

    expect(h.disks.state(disk.id)).toMatchObject({ problem: { code: "not-ready" }, health: null });
    expect(h.client.callsTo("disk.readHealth")).toEqual([]);
  });
});

describe("the operation queue", () => {
  it("runs the operations of one disk one at a time", async () => {
    const disk = h.add();
    await ready();
    const release = h.client.hold("pool.import");

    const waking = h.disks.wake(disk.id);
    const sleeping = h.disks.sleep(disk.id);
    await tick(10_000);
    expect(h.client.callsTo("pool.export")).toEqual([]);
    expect(h.disks.state(disk.id).power).toBe("waking");

    release();
    await Promise.all([waking, sleeping]);

    expect(operations().indexOf("pool.import")).toBeLessThan(operations().indexOf("pool.export"));
    expect(h.disks.state(disk.id).power).toBe("asleep");
  });

  it("lets different disks wake in parallel", async () => {
    const first = h.add();
    const second = h.add();
    await ready();
    const release = h.client.hold("pool.import");

    const both = Promise.all([h.disks.wake(first.id), h.disks.wake(second.id)]);
    await tick(0);
    expect(h.client.callsTo("pool.import")).toHaveLength(2);

    release();
    await both;
  });

  it("shares one wake between concurrent callers", async () => {
    const disk = h.add();
    await ready();

    const [one, two, three] = await Promise.all([
      h.disks.ensurePoolAwake(disk.poolId),
      h.disks.ensurePoolAwake(disk.poolId),
      h.disks.wake(disk.id),
    ]);

    expect(one).toEqual(two);
    expect(three).toBeUndefined();
    expect(h.client.callsTo("pool.import")).toHaveLength(1);
    expect(h.client.callsTo("usb.bind")).toHaveLength(1);
  });

  it("tries a Busy helper call again with a pause, for up to 30 seconds", async () => {
    const disk = h.add();
    await ready();
    h.client.failNext("pool.import", new HelperError("Busy", "busy"));
    h.client.failNext("pool.import", new HelperError("Busy", "busy"));

    const awake = h.disks.ensurePoolAwake(disk.poolId);
    await tick(5000);

    expect(await awake).toMatchObject({ poolName: disk.poolName });
    expect(h.client.callsTo("pool.import")).toHaveLength(3);
  });

  it("gives a Busy that does not end up after 30 seconds", async () => {
    const disk = h.add();
    await ready();
    for (let count = 0; count < 100; count += 1) h.client.failNext("pool.import", new HelperError("Busy", "still busy"));

    const result = outcome(h.disks.ensurePoolAwake(disk.poolId));
    await tick(29_000);
    expect(h.disks.state(disk.id).power).toBe("waking");
    await tick(2000);

    expect(await result).toMatchObject({ code: "failed", message: "still busy" });
  });
});

describe("leases", () => {
  it("a run lease keeps the disk awake, and releasing the last lease sleeps it", async () => {
    const disk = h.add();
    await ready();
    const lease = h.disks.leases.acquireRun(disk.poolId, { runId: "run-1", keepAwake: false });
    await h.disks.ensurePoolAwake(disk.poolId);

    await expect(h.disks.sleep(disk.id)).rejects.toMatchObject({ code: "run-active" });
    expect(h.disks.state(disk.id).leases).toMatchObject([{ kind: "run", holderId: "run-1", expiresAt: null, keepAwake: false }]);
    await tick(TEN_MINUTES * 2);
    expect(h.disks.state(disk.id).power).toBe("awake");

    h.disks.leases.release(lease);
    await tick(0);

    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", leases: [] });
  });

  it("does not sleep when the disk's setting is off", async () => {
    const disk = h.add();
    await ready();
    h.disks.updateSettings(disk.id, { sleepWhenIdle: false });
    const lease = h.disks.leases.acquireRun(disk.poolId, { runId: "run-1", keepAwake: false });
    await h.disks.ensurePoolAwake(disk.poolId);

    h.disks.leases.release(lease);
    await tick(0);

    expect(h.disks.state(disk.id).power).toBe("awake");
  });

  it("does not sleep for that wake when a released run asked to keep it awake", async () => {
    const disk = h.add();
    await ready();
    const keeper = h.disks.leases.acquireRun(disk.poolId, { runId: "run-1", keepAwake: true });
    const other = h.disks.leases.acquireRun(disk.poolId, { runId: "run-2", keepAwake: false });
    await h.disks.ensurePoolAwake(disk.poolId);

    h.disks.leases.release(keeper);
    h.disks.leases.release(other);
    await tick(0);

    expect(h.disks.state(disk.id).power).toBe("awake");
  });

  it("ends a browse lease 10 minutes after its last touch, and then sleeps the disk", async () => {
    const disk = h.add();
    await ready();
    const reasons: string[] = [];
    await h.disks.ensurePoolAwake(disk.poolId);
    const lease = h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => reasons.push(reason) });
    expect(h.disks.state(disk.id).leases[0]?.expiresAt).toBe(new Date(Date.now() + TEN_MINUTES).toISOString());

    await tick(TEN_MINUTES - 1000);
    h.disks.leases.touch(lease);
    await tick(TEN_MINUTES - 1);
    expect(reasons).toEqual([]);
    expect(h.disks.state(disk.id).power).toBe("awake");
    await tick(1);

    expect(reasons).toEqual(["timeout"]);
    await tick(0);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", leases: [] });
  });

  it("holds a disk woken by hand for 10 minutes after the last action", async () => {
    const disk = h.add();
    await ready();

    await h.disks.wake(disk.id);
    expect(h.disks.state(disk.id).leases).toMatchObject([{ kind: "hand", expiresAt: expect.any(String) }]);
    await tick(TEN_MINUTES - 1);
    await h.disks.ensurePoolAwake(disk.poolId);
    await tick(TEN_MINUTES - 1);
    expect(h.disks.state(disk.id).power).toBe("awake");
    await tick(1);
    await tick(0);

    expect(h.disks.state(disk.id).power).toBe("asleep");
  });

  it("extends the hand lease on touchHand, and never takes one", async () => {
    const byHand = h.add();
    const other = h.add({ imported: true });
    await ready();
    await h.disks.wake(byHand.id);

    await tick(TEN_MINUTES - 1);
    h.disks.leases.touchHand(byHand.poolId);
    h.disks.leases.touchHand(other.poolId);
    await tick(TEN_MINUTES - 1);
    expect(h.disks.state(byHand.id).power).toBe("awake");
    expect(h.disks.state(other.id).leases.map((lease) => lease.kind)).not.toContain("hand");
    await tick(1);
    await tick(0);

    expect(h.disks.state(byHand.id).power).toBe("asleep");
  });

  it("refuses a manual sleep while someone browses, unless browsing ends", async () => {
    const disk = h.add();
    await ready();
    await h.disks.ensurePoolAwake(disk.poolId);
    const reasons: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => reasons.push(reason) });
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s2", onEnd: (reason) => reasons.push(reason) });
    await h.disks.wake(disk.id);

    await expect(h.disks.sleep(disk.id)).rejects.toMatchObject({ code: "browse-open" });
    expect(reasons).toEqual([]);

    await h.disks.sleep(disk.id, { endBrowsing: true });

    expect(reasons).toEqual(["sleep", "sleep"]);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", leases: [] });
  });

  it("ends browsing that began while the sleep waited its turn", async () => {
    const disk = h.add();
    await ready();
    const release = h.client.hold("pool.import");
    const waking = h.disks.wake(disk.id);
    const sleeping = h.disks.sleep(disk.id, { endBrowsing: true });
    await tick(0);
    const reasons: string[] = [];
    h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: (reason) => reasons.push(reason) });

    release();
    await Promise.all([waking, sleeping]);

    expect(reasons).toEqual(["sleep"]);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", leases: [] });
  });

  it("ignores the sleep setting for a manual sleep", async () => {
    const disk = h.add({ imported: true });
    await ready();
    h.disks.updateSettings(disk.id, { sleepWhenIdle: false });

    await h.disks.sleep(disk.id);

    expect(h.disks.state(disk.id).power).toBe("asleep");
  });

  it("does not unbind a disk that is bound without its pool imported", async () => {
    const disk = h.add({ bound: true });
    await ready();
    const lease = h.disks.leases.acquireRun(disk.poolId, { runId: "run-1", keepAwake: false });

    h.disks.leases.release(lease);
    await tick(0);

    expect(h.client.callsTo("usb.unbind")).toEqual([]);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", poolImported: false });
  });
});

describe("import anyway", () => {
  it("is refused without confirmation or with another problem", async () => {
    const disk = h.add();
    await ready();

    await expect(h.disks.importAnyway(disk.poolId, { confirmed: true })).rejects.toMatchObject({ code: "not-applicable" });

    setPoolProblem(h.database.db, disk.poolId, { code: "pool-in-use-elsewhere", message: "held", at: new Date().toISOString() });
    await expect(h.disks.importAnyway(disk.poolId, { confirmed: false })).rejects.toMatchObject({ code: "not-applicable" });
    expect(h.client.callsTo("pool.importForce")).toEqual([]);
    expect(h.audit).toEqual([]);
  });

  it("imports with force once and writes the audit entry", async () => {
    const disk = h.add({ heldElsewhere: true });
    await ready();
    expect(await outcome(h.disks.ensurePoolAwake(disk.poolId))).toMatchObject({ code: "pool-in-use-elsewhere" });

    await h.disks.importAnyway(disk.poolId, { confirmed: true });

    expect(h.client.callsTo("pool.importForce")).toHaveLength(1);
    expect(h.client.callsTo("pool.import")).toEqual([]);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", problem: null });
    expect(h.disks.state(disk.id).leases.map((lease) => lease.kind)).toContain("hand");
    expect(h.audit).toMatchObject([{ action: "pool-import-anyway", disk: { id: disk.id, name: `Disk ${disk.id}` }, result: "succeeded" }]);
    expect(h.audit[0]?.detail).toContain(disk.poolName);
    expect(h.audit[0]?.detail).toContain(disk.guid);
  });

  it("writes an audit entry with ZFS's message when the forced import fails", async () => {
    const disk = h.add({ heldElsewhere: true });
    await ready();
    await outcome(h.disks.ensurePoolAwake(disk.poolId));
    h.client.failNext("pool.importForce", new HelperError("CommandFailed", "cannot import: I/O error"));

    await h.disks.importAnyway(disk.poolId, { confirmed: true });

    expect(h.audit).toMatchObject([{ action: "pool-import-anyway", result: "failed" }]);
    expect(h.audit[0]?.detail).toContain("cannot import: I/O error");
    expect(h.audit[0]?.detail).toContain(disk.guid);
    expect(h.client.callsTo("pool.importForce")).toHaveLength(1);
  });
});

describe("after a restart", () => {
  it("holds a disk found awake for 10 minutes and then sleeps it", async () => {
    const disk = h.add({ imported: true });
    await ready();

    expect(h.disks.state(disk.id).leases).toMatchObject([{ kind: "restart", holderId: "restart", expiresAt: expect.any(String) }]);
    await tick(TEN_MINUTES - 1);
    expect(h.disks.state(disk.id).power).toBe("awake");
    await tick(1);
    await tick(0);

    expect(h.disks.state(disk.id)).toMatchObject({ power: "asleep", leases: [] });
  });

  it("gives no lease to a disk that sleeps or is bound without its pool", async () => {
    const asleep = h.add();
    const bound = h.add({ bound: true });
    await ready();

    expect(h.disks.state(asleep.id).leases).toEqual([]);
    expect(h.disks.state(bound.id).leases).toEqual([]);
  });

  it("keeps the disk awake past the restart lease while a run holds it", async () => {
    const disk = h.add({ imported: true });
    await ready();
    const lease = h.disks.leases.acquireRun(disk.poolId, { runId: "run-1", keepAwake: false });

    await tick(TEN_MINUTES * 2);
    expect(h.disks.state(disk.id)).toMatchObject({ power: "awake", leases: [{ kind: "run" }] });

    h.disks.leases.release(lease);
    await tick(0);
    expect(h.disks.state(disk.id).power).toBe("asleep");
  });

  it("keeps a saved problem", async () => {
    const disk = h.add({ imported: true });
    setPoolProblem(h.database.db, disk.poolId, { code: "export-failed", message: "pool is busy", at: "2026-01-01T00:00:00.000Z" });

    await ready();

    expect(h.disks.state(disk.id).problem).toEqual({ code: "export-failed", message: "pool is busy", at: "2026-01-01T00:00:00.000Z" });
  });

  it("covers a helper that still runs an operation with the Busy retry", async () => {
    const disk = h.add({ imported: true });
    await ready();
    h.client.failNext("pool.export", new HelperError("Busy", "an operation is running"));

    await tick(0);
    const sleeping = h.disks.sleep(disk.id);
    await tick(1000);
    await sleeping;

    expect(h.client.callsTo("pool.export")).toHaveLength(2);
    expect(h.disks.state(disk.id).power).toBe("asleep");
  });
});

describe("settings", () => {
  it("changes the label and the sleep setting and tells listeners", async () => {
    const disk = h.add({ label: "Photos" });
    h.add({ label: "Archive" });
    await ready();
    const changes: string[] = [];
    h.disks.onStateChange((state) => changes.push(state.diskId));

    const detail = h.disks.updateSettings(disk.id, { label: "  Family  ", sleepWhenIdle: false });

    expect(detail).toMatchObject({ label: "Family", sleepWhenIdle: false });
    expect(h.disks.list().map((summary) => summary.label)).toEqual(["Archive", "Family"]);
    expect(changes).toEqual([disk.id]);
  });

  it("refuses an empty, too long or taken label, whatever its case", async () => {
    const disk = h.add({ label: "Photos" });
    h.add({ label: "Archive" });
    await ready();

    expect(() => h.disks.updateSettings(disk.id, { label: "   " })).toThrow(expect.objectContaining({ code: "label-missing" }));
    expect(() => h.disks.updateSettings(disk.id, { label: "x".repeat(61) })).toThrow(expect.objectContaining({ code: "label-missing" }));
    expect(() => h.disks.updateSettings(disk.id, { label: "ARCHIVE" })).toThrow(expect.objectContaining({ code: "label-in-use" }));
    expect(() => h.disks.updateSettings(disk.id, { label: "photos" })).not.toThrow();
    expect(() => h.disks.updateSettings("nope", {})).toThrow(expect.objectContaining({ code: "unknown-disk" }));
  });

  it("lists the USB disks with the label they are added as", async () => {
    const disk = h.add({ label: "Photos", bound: true });
    h.add({ known: false });
    await ready();

    const listing = await h.disks.listUsbDisks();

    expect(listing.map((device) => [device.busId, device.addedAs])).toEqual([
      [disk.busId, "Photos"],
      ["2-2", null],
    ]);
  });
});
