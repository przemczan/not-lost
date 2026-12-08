import type { MirrorDiskChange } from "@notlost/contracts";
import { setPoolProblem } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import { DiskHarness, type KnownDisk, type MirrorPool } from "./test-kit.ts";
import { runningScan } from "./testing.ts";

let h: DiskHarness;

const confirmation = { id: "5a0c2b8e-56a4-4a43-9d6f-0d4a4c1b2a11", typed: "tank" };
const TB = 1_000_000_000_000;
const NEW_BUS = "4-1";
const NEW_DEVICE = "sdx";

const tick = async (milliseconds: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(milliseconds);
};

/** Moves the fake clock on until the check passes, as background work goes on. */
async function until(check: () => void | Promise<void>): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await check();
      return;
    } catch (error) {
      if (attempt > 50) throw error;
      await tick(100);
    }
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  h = new DiskHarness();
});

afterEach(() => {
  h.disks.close();
  vi.useRealTimers();
});

const flows = () => h.disks.mirrorDisks;
const leaseKinds = (poolId: string): string[] => h.disks.getPool(poolId)?.leases.map((lease) => `${lease.kind}:${lease.holderId}`) ?? [];
const memberRows = (poolId: string) => h.members(poolId).map((member) => [member.diskId, member.vdevGuid]);
/** The Pool's members as [Disk id, vdev GUID], in any order: a new Disk's id is random. */
function expectMembers(poolId: string, rows: readonly (readonly [string | null, string | null])[]): void {
  expect(memberRows(poolId)).toHaveLength(rows.length);
  expect(memberRows(poolId)).toEqual(expect.arrayContaining(rows.map((row) => [...row])));
}
const auditActions = () => h.audit.map((entry) => `${entry.action}:${entry.result}`);

/** A USB disk that isn't added: unbound until the flow binds it. */
function plugNew(sizeBytes = 2 * TB, busId = NEW_BUS): void {
  h.usb.addDevice({
    busId,
    vendor: "1234",
    product: "9999",
    serial: `NEW-${busId}`,
    blockDevices: [NEW_DEVICE],
    model: "Big Disk",
    sizeBytes,
  });
}

/** A Single Pool on an added Disk, imported, with its member's vdev GUID known. */
async function singlePool(): Promise<KnownDisk> {
  const disk = h.add({
    imported: true,
    label: "Photos",
    storedVdevGuid: "7001",
    hostMembers: [{ vdevGuid: "7001", disk: "sda", partitionUuid: null, partitionNumber: null, wholeDisk: true }],
  });
  await h.disks.ready;
  await tick(0);
  return disk;
}

async function mirrorPool(seed: Parameters<DiskHarness["addMirror"]>[0] = {}): Promise<MirrorPool> {
  const mirror = h.addMirror({ imported: true, ...seed });
  await h.disks.ready;
  await tick(0);
  return mirror;
}

const wipe = (busId = NEW_BUS) => h.disks.preparations.wipe(busId, { confirmation });

/** Add disk on the new disk, until it is added; answers the new Disk's id. */
async function addNewDisk(label = "Photos B"): Promise<string> {
  await h.disks.preparations.add(NEW_BUS, { label });
  let diskId = "";
  await until(async () => {
    const preparation = await h.disks.preparations.get(NEW_BUS);
    expect(preparation.addition).toMatchObject({ status: "added" });
    diskId = preparation.addition?.diskId ?? "";
  });
  return diskId;
}

/** The resilver ends on the host and the next status read sees it. */
async function endResilver(poolName: string, poolId: string): Promise<void> {
  h.zfsHost.finishResilver(poolName);
  await tick(5000);
  await h.disks.poolStatus(poolId);
  await tick(0);
}

describe("Add a mirror disk", () => {
  it("picks, wipes, attaches and adds the new disk, holding the Pool awake until the resilver ends", async () => {
    const disk = await singlePool();
    plugNew();

    const started = await flows().start(disk.poolId, { mode: "add" });
    expect(started).toMatchObject({
      poolName: disk.poolName,
      mode: "add",
      step: "pick",
      blocked: null,
      staying: { vdevGuid: "7001", diskId: disk.id, diskLabel: "Photos", missing: false, sizeBytes: TB },
      leaving: null,
      busId: null,
      preparation: null,
      activity: null,
      newVdevGuid: null,
    });
    expect(started.candidates.find((candidate) => candidate.busId === NEW_BUS)).toMatchObject({ tooSmall: false, blocked: null });
    expect(started.candidates.find((candidate) => candidate.busId === disk.busId)).toMatchObject({ blocked: { reason: "added" } });
    expect(leaseKinds(disk.poolId)).toContain("hand:mirror-disk");

    expect(await flows().get(disk.poolId, { mode: "add", busId: NEW_BUS })).toMatchObject({ step: "wipe", candidates: [] });
    await wipe();
    expect(await flows().get(disk.poolId, { mode: "add", busId: NEW_BUS })).toMatchObject({
      step: "attach",
      busId: NEW_BUS,
      preparation: { beingPrepared: true, busId: NEW_BUS },
    });

    const attached = await flows().attach(disk.poolId, NEW_BUS);
    const newGuid = attached.newVdevGuid ?? "";
    expect(attached).toMatchObject({ step: "add", blocked: null, busId: NEW_BUS, activity: null, preparation: { step: "add" } });
    expect(newGuid).not.toBe("");
    expect(h.poolRow(disk.poolId)?.layout).toBe("mirror");
    expect(h.members(disk.poolId)).toMatchObject([
      { diskId: disk.id, vdevGuid: "7001" },
      { diskId: null, vdevGuid: newGuid, wholeDisk: true, missingSince: null },
    ]);
    expect(leaseKinds(disk.poolId)).toEqual(expect.arrayContaining(["hand:mirror-disk", "upkeep:resilver"]));
    // Attach writes no entry of its own; its wipe is audited.
    expect(auditActions()).toEqual(["disk-wipe:succeeded"]);
    // Read back without the disk in the address, as after Attach.
    expect(await flows().get(disk.poolId, { mode: "add" })).toMatchObject({ step: "add", busId: NEW_BUS, newVdevGuid: newGuid });

    const newDiskId = await addNewDisk();
    expectMembers(disk.poolId, [
      [disk.id, "7001"],
      [newDiskId, newGuid],
    ]);
    expect(h.poolRow(disk.poolId)?.problemCode).toBeNull();
    expect(leaseKinds(disk.poolId)).not.toContain("hand:mirror-disk");
    expect(await flows().get(disk.poolId, { mode: "add" })).toMatchObject({ step: "add", preparation: { addition: { status: "added" } } });
    // Still resilvering: the Pool and both Disks stay awake.
    expect(leaseKinds(disk.poolId)).toContain("upkeep:resilver");
    expect(h.disks.state(newDiskId).power).toBe("awake");

    await endResilver(disk.poolName, disk.poolId);
    expect(leaseKinds(disk.poolId)).not.toContain("upkeep:resilver");
    expect(memberRows(disk.poolId)).toHaveLength(2);
    flows().leave(disk.poolId);
  });

  it("goes on at each step after a server restart, and starts the wipe again after a helper restart", async () => {
    const disk = await singlePool();
    plugNew();
    await flows().start(disk.poolId, { mode: "add" });
    await wipe();

    const restart = (): void => {
      h.disks.close();
      h.withTimings({});
    };
    restart();
    await h.disks.ready;
    expect(await flows().get(disk.poolId, { mode: "add", busId: NEW_BUS })).toMatchObject({ step: "attach" });

    h.client.restart();
    expect(await flows().get(disk.poolId, { mode: "add", busId: NEW_BUS })).toMatchObject({
      step: "wipe",
      preparation: { beingPrepared: false },
    });
    await expect(flows().attach(disk.poolId, NEW_BUS)).rejects.toMatchObject({ code: "not-prepared" });
    // Start again: wiped once more, it goes on to Attach.
    await wipe();
    const attached = await flows().attach(disk.poolId, NEW_BUS);

    restart();
    await h.disks.ready;
    await tick(0);
    // Memory is gone: the stored member on no Disk and the status's device find the new disk.
    expect(await flows().get(disk.poolId, { mode: "add" })).toMatchObject({
      step: "add",
      busId: NEW_BUS,
      newVdevGuid: attached.newVdevGuid,
      blocked: null,
      preparation: { step: "add", startAgain: false },
    });
    const newDiskId = await addNewDisk();
    expectMembers(disk.poolId, [
      [disk.id, "7001"],
      [newDiskId, attached.newVdevGuid],
    ]);
  });

  it("leaves the Pool usable while imported before Add disk, and pool-incomplete once it wakes again", async () => {
    const disk = await singlePool();
    plugNew();
    await flows().start(disk.poolId, { mode: "add" });
    await wipe();
    await flows().attach(disk.poolId, NEW_BUS);
    flows().leave(disk.poolId);

    await expect(h.disks.ensurePoolAwake(disk.poolId)).resolves.toMatchObject({ poolId: disk.poolId });
    await h.disks.wakePool(disk.poolId);
    expect(h.poolRow(disk.poolId)?.problemCode).toBeNull();

    await endResilver(disk.poolName, disk.poolId);
    await h.disks.sleepPool(disk.poolId);
    await expect(h.disks.ensurePoolAwake(disk.poolId)).rejects.toMatchObject({ code: "pool-incomplete" });
    expect(h.poolRow(disk.poolId)?.problemCode).toBe("pool-incomplete");
  });
});

describe("Replace a mirror disk", () => {
  it("replaces a failing side, which leaves once the resilver ends, its Disk forgotten", async () => {
    const mirror = await mirrorPool();
    const [stay, leave] = mirror.sides;
    plugNew();
    const removed: string[] = [];
    h.disks.onDiskRemoved((diskId) => removed.push(diskId));

    const started = await flows().start(mirror.poolId, { mode: "replace", member: leave.member.vdevGuid });
    expect(started).toMatchObject({
      step: "pick",
      blocked: null,
      staying: { vdevGuid: stay.member.vdevGuid, diskId: stay.id, missing: false, sizeBytes: TB },
      leaving: { vdevGuid: leave.member.vdevGuid, diskId: leave.id, diskLabel: leave.label, missing: false, diskFate: "forgotten" },
    });
    await wipe();
    const replaced = await flows().replace(mirror.poolId, { busId: NEW_BUS, member: leave.member.vdevGuid, confirmation });
    const newGuid = replaced.newVdevGuid ?? "";
    expect(replaced).toMatchObject({ step: "add", blocked: null, busId: NEW_BUS });
    expectMembers(mirror.poolId, [
      [stay.id, stay.member.vdevGuid],
      [leave.id, leave.member.vdevGuid],
      [null, newGuid],
    ]);
    expect(h.poolRow(mirror.poolId)?.layout).toBe("mirror");
    expect(h.audit.at(-1)).toEqual({
      action: "mirror-disk-replace",
      pool: { id: mirror.poolId, name: mirror.poolName },
      disk: { id: leave.id, name: leave.label },
      result: "succeeded",
      detail: `Replaced ${leave.label} (vdev GUID ${leave.member.vdevGuid}) in pool ${mirror.poolName} (GUID ${mirror.guid}) with USB disk Big Disk (2 TB) on USB port ${NEW_BUS}, fingerprint 1234:9999:NEW-${NEW_BUS}. Confirmation ${confirmation.id}.`,
    });
    const status = await h.disks.poolStatus(mirror.poolId);
    expect(status?.members.map((member) => [member.vdevGuid, member.replacing])).toEqual([
      [stay.member.vdevGuid, null],
      [leave.member.vdevGuid, "old"],
      [newGuid, "new"],
    ]);
    // Three stored members while ZFS replaces a side: a wake by hand of the imported Pool checks them and goes on.
    const newDiskId = await addNewDisk();
    await h.disks.wakePool(mirror.poolId);
    expect(h.poolRow(mirror.poolId)?.problemCode).toBeNull();
    expect(leaseKinds(mirror.poolId)).toContain("upkeep:resilver");

    await endResilver(mirror.poolName, mirror.poolId);

    expectMembers(mirror.poolId, [
      [stay.id, stay.member.vdevGuid],
      [newDiskId, newGuid],
    ]);
    expect(h.row(leave.id)).toBeUndefined();
    expect(removed).toEqual([leave.id]);
    // The done alert still says which Disk left, and what became of it.
    expect(await flows().get(mirror.poolId, { mode: "replace", member: leave.member.vdevGuid })).toMatchObject({
      step: "add",
      leaving: { diskId: leave.id, diskLabel: leave.label, diskFate: "forgotten" },
    });
    expect(leaseKinds(mirror.poolId)).not.toContain("upkeep:resilver");
  });

  it("keeps the leaving side's Disk when it holds another Pool", async () => {
    const mirror = await mirrorPool();
    const [, leave] = mirror.sides;
    h.addPool({
      id: leave.id,
      poolId: "x",
      busId: leave.busId,
      guid: "61",
      poolName: "x",
      blockDevices: [leave.member.disk],
      addPool: () => undefined,
    });
    plugNew();

    expect((await flows().start(mirror.poolId, { mode: "replace", member: leave.member.vdevGuid })).leaving?.diskFate).toBe("kept");
    await wipe();
    await flows().replace(mirror.poolId, { busId: NEW_BUS, member: leave.member.vdevGuid, confirmation });
    await addNewDisk();
    await endResilver(mirror.poolName, mirror.poolId);

    expect(h.members(mirror.poolId).some((member) => member.diskId === leave.id)).toBe(false);
    expect(h.disks.get(leave.id)?.pools.map((pool) => pool.name)).toEqual([`second${leave.id}`]);
  });

  it("removes the side that left when the resilver ended while the server was down", async () => {
    const mirror = await mirrorPool();
    const [stay, leave] = mirror.sides;
    plugNew();
    await flows().start(mirror.poolId, { mode: "replace", member: leave.member.vdevGuid });
    await wipe();
    const replaced = await flows().replace(mirror.poolId, { busId: NEW_BUS, member: leave.member.vdevGuid, confirmation });
    const newDiskId = await addNewDisk();

    h.disks.close();
    h.zfsHost.finishResilver(mirror.poolName);
    h.withTimings({});
    await h.disks.ready;
    await h.disks.poolStatus(mirror.poolId);
    await tick(0);

    expectMembers(mirror.poolId, [
      [stay.id, stay.member.vdevGuid],
      [newDiskId, replaced.newVdevGuid],
    ]);
    expect(h.row(leave.id)).toBeUndefined();
  });

  it("fills a missing side, clearing missing_since and pool-degraded once the resilver ends", async () => {
    const mirror = await mirrorPool({ plugged: [true, false], missingSince: [null, "2026-11-01T00:00:00.000Z"] });
    const [stay, leave] = mirror.sides;
    setPoolProblem(h.database.db, mirror.poolId, { code: "pool-degraded", message: "One copy.", at: "2026-11-01T00:00:00.000Z" });
    plugNew();

    const started = await flows().start(mirror.poolId, { mode: "replace", member: leave.member.vdevGuid });
    expect(started).toMatchObject({ leaving: { diskId: leave.id, missing: true, sizeBytes: null, diskFate: "forgotten" } });
    await wipe();
    const replaced = await flows().replace(mirror.poolId, { busId: NEW_BUS, member: leave.member.vdevGuid, confirmation });
    expect((await h.disks.poolStatus(mirror.poolId))?.members.map((member) => member.replacing)).toEqual([null, "old", "new"]);
    const newDiskId = await addNewDisk();
    await endResilver(mirror.poolName, mirror.poolId);

    expectMembers(mirror.poolId, [
      [stay.id, stay.member.vdevGuid],
      [newDiskId, replaced.newVdevGuid],
    ]);
    expect(h.members(mirror.poolId).map((member) => member.missingSince)).toEqual([null, null]);
    expect(h.poolRow(mirror.poolId)?.problemCode).toBeNull();
    expect(h.row(leave.id)).toBeUndefined();
  });

  it("audits a replace the host failed, keeping every member, and nothing for a refused confirmation", async () => {
    const mirror = await mirrorPool();
    const [, leave] = mirror.sides;
    const member = leave.member.vdevGuid;
    plugNew();
    await flows().start(mirror.poolId, { mode: "replace", member });
    await wipe();

    h.client.failNext(
      "pool.replaceMirrorDisk",
      new HelperError("NotAllowed", "The phrase doesn't match.", { reason: "confirmation-mismatch" }),
    );
    await expect(flows().replace(mirror.poolId, { busId: NEW_BUS, member, confirmation })).rejects.toMatchObject({
      code: "confirmation-mismatch",
    });
    expect(auditActions()).toEqual(["disk-wipe:succeeded"]);

    h.client.hostFailsNext("pool.replaceMirrorDisk", "cannot replace: device is too small");
    await expect(flows().replace(mirror.poolId, { busId: NEW_BUS, member, confirmation })).rejects.toMatchObject({
      code: "replace-failed",
      message: "cannot replace: device is too small",
    });
    expect(auditActions()).toEqual(["disk-wipe:succeeded", "mirror-disk-replace:failed"]);
    expect(h.audit.at(-1)?.detail).toContain("failed: cannot replace: device is too small");

    h.client.failNext("pool.replaceMirrorDisk", new HelperError("TimedOut", "zpool replace took too long."));
    await expect(flows().replace(mirror.poolId, { busId: NEW_BUS, member, confirmation })).rejects.toMatchObject({
      code: "replace-failed",
    });
    expect(auditActions()).toEqual(["disk-wipe:succeeded", "mirror-disk-replace:failed", "mirror-disk-replace:failed"]);
    expect(h.members(mirror.poolId)).toHaveLength(2);
    expect(await flows().get(mirror.poolId, { mode: "replace", member })).toMatchObject({
      step: "attach",
      activity: { status: "failed", message: "zpool replace took too long." },
    });
  });
});

describe("<pool>'s other disk is lost", () => {
  it("marks the member on no Disk lost, so the Pool wakes degraded and Replace fills the side", async () => {
    const mirror = h.addMirror({ secondAdded: false, plugged: [true, false] });
    const [stay, lost] = mirror.sides;
    await h.disks.ready;
    await expect(h.disks.ensurePoolAwake(mirror.poolId)).rejects.toMatchObject({ code: "pool-incomplete" });

    expect(() => flows().markLost("nope", lost.member.vdevGuid)).toThrow(expect.objectContaining({ code: "not-found" }));
    expect(() => flows().markLost(mirror.poolId, "999")).toThrow(expect.objectContaining({ code: "not-found" }));
    expect(() => flows().markLost(mirror.poolId, stay.member.vdevGuid)).toThrow(expect.objectContaining({ code: "not-incomplete" }));
    expect(h.audit).toEqual([]);

    flows().markLost(mirror.poolId, lost.member.vdevGuid);

    expect(h.poolRow(mirror.poolId)).toMatchObject({ problemCode: "pool-degraded" });
    expect(h.members(mirror.poolId).map((member) => member.missingSince)).toEqual([null, expect.any(String)]);
    expect(h.audit).toMatchObject([
      { action: "mirror-disk-lost", pool: { id: mirror.poolId }, disk: { id: stay.id }, result: "succeeded" },
    ]);
    expect(h.client.calls.filter((call) => !call.startsWith("usb.list") && !call.startsWith("pool.list"))).toEqual([]);
    expect(() => flows().markLost(mirror.poolId, lost.member.vdevGuid)).toThrow(expect.objectContaining({ code: "not-incomplete" }));

    await h.disks.ensurePoolAwake(mirror.poolId);
    expect(h.disks.getPool(mirror.poolId)).toMatchObject({ state: "degraded", problem: { code: "pool-degraded" } });

    plugNew();
    const started = await flows().start(mirror.poolId, { mode: "replace", member: lost.member.vdevGuid });
    expect(started).toMatchObject({ step: "pick", leaving: { diskId: null, missing: true, diskFate: null } });
    await wipe();
    const replaced = await flows().replace(mirror.poolId, { busId: NEW_BUS, member: lost.member.vdevGuid, confirmation });
    expect(h.audit.at(-1)).toMatchObject({ action: "mirror-disk-replace", disk: { id: stay.id }, result: "succeeded" });
    expect(h.audit.at(-1)?.detail).toContain(`Replaced the missing disk (vdev GUID ${lost.member.vdevGuid})`);
    const newDiskId = await addNewDisk();
    await endResilver(mirror.poolName, mirror.poolId);

    expectMembers(mirror.poolId, [
      [stay.id, stay.member.vdevGuid],
      [newDiskId, replaced.newVdevGuid],
    ]);
    expect(h.poolRow(mirror.poolId)?.problemCode).toBeNull();
  });
});

const attachCalls = () => h.client.callsTo("pool.attachMirrorDisk");

describe("refusals before any host command", () => {
  it("refuses a Pool that isn't imported, one with a run, and one resilvering", async () => {
    const asleep = h.add({ storedVdevGuid: "7001" });
    const disk = await singlePool();
    plugNew();

    await expect(flows().start(asleep.poolId, { mode: "add" })).rejects.toMatchObject({ code: "asleep" });
    expect(await flows().get(asleep.poolId, { mode: "add" })).toMatchObject({ blocked: "asleep", candidates: [] });
    await expect(flows().attach(asleep.poolId, NEW_BUS)).rejects.toMatchObject({ code: "asleep" });

    const lease = h.disks.leases.acquireRun(disk.poolId, { runId: "r1", keepAwake: false });
    await expect(flows().start(disk.poolId, { mode: "add" })).rejects.toMatchObject({ code: "run-active" });
    await expect(flows().attach(disk.poolId, NEW_BUS)).rejects.toMatchObject({ code: "run-active" });
    h.disks.leases.release(lease);

    h.client.setScan(disk.poolName, runningScan("resilver"));
    await tick(5000);
    await expect(flows().start(disk.poolId, { mode: "add" })).rejects.toMatchObject({ code: "resilvering" });
    await expect(flows().attach(disk.poolId, NEW_BUS)).rejects.toMatchObject({ code: "resilvering" });
    expect(attachCalls()).toEqual([]);
    expect(leaseKinds(disk.poolId)).not.toContain("hand:mirror-disk");
  });

  it("refuses Add on a Mirror and Replace on a Single Pool, and a member the Pool doesn't have", async () => {
    const mirror = h.addMirror({ imported: true });
    const disk = await singlePool();

    await expect(flows().start(mirror.poolId, { mode: "add" })).rejects.toMatchObject({ code: "wrong-layout" });
    await expect(flows().start(disk.poolId, { mode: "replace", member: "7001" })).rejects.toMatchObject({ code: "wrong-layout" });
    await expect(flows().start(mirror.poolId, { mode: "replace", member: "999" })).rejects.toMatchObject({ code: "not-found" });
    await expect(flows().start("nope", { mode: "add" })).rejects.toMatchObject({ code: "not-found" });
    await expect(flows().replace(mirror.poolId, { busId: NEW_BUS, member: "999", confirmation })).rejects.toMatchObject({
      code: "not-found",
    });
    expect(h.client.callsTo("pool.replaceMirrorDisk")).toEqual([]);
  });

  it("disables a disk smaller than the pool, and refuses it", async () => {
    const disk = await singlePool();
    plugNew(TB / 2);

    const started: MirrorDiskChange = await flows().start(disk.poolId, { mode: "add" });
    expect(started.candidates.find((candidate) => candidate.busId === NEW_BUS)).toMatchObject({ tooSmall: true });
    await wipe();
    await expect(flows().attach(disk.poolId, NEW_BUS)).rejects.toMatchObject({
      code: "too-small",
      message: expect.stringContaining("1 TB"),
    });
    expect(attachCalls()).toEqual([]);
  });

  it("refuses a disk this flow didn't wipe, and one the helper refuses", async () => {
    const disk = await singlePool();
    plugNew();
    await flows().start(disk.poolId, { mode: "add" });

    await expect(flows().attach(disk.poolId, NEW_BUS)).rejects.toMatchObject({ code: "not-prepared" });
    await wipe();
    h.client.refuseDisk(NEW_BUS, { reason: "target-system", message: "sdx holds the system." });
    await expect(flows().attach(disk.poolId, NEW_BUS)).rejects.toMatchObject({ code: "target-system" });
    h.client.refuseDisk(NEW_BUS, null);
    h.client.failNext("pool.attachMirrorDisk", new HelperError("NotAllowed", "sdx is mounted.", { reason: "target-in-use" }));
    await expect(flows().attach(disk.poolId, NEW_BUS)).rejects.toMatchObject({ code: "target-in-use" });
    expect(h.members(disk.poolId)).toHaveLength(1);
    expect(h.poolRow(disk.poolId)?.layout).toBe("single");
  });

  it("shows an attach the host failed on the step, writing no entry", async () => {
    const disk = await singlePool();
    plugNew();
    await flows().start(disk.poolId, { mode: "add" });
    await wipe();
    h.client.failNext("pool.attachMirrorDisk", new HelperError("CommandFailed", "cannot attach sdx to 7001: device is busy"));

    await expect(flows().attach(disk.poolId, NEW_BUS)).rejects.toMatchObject({ code: "attach-failed" });

    expect(await flows().get(disk.poolId, { mode: "add" })).toMatchObject({
      step: "attach",
      busId: NEW_BUS,
      activity: { status: "failed", message: "cannot attach sdx to 7001: device is busy" },
    });
    expect(auditActions()).toEqual(["disk-wipe:succeeded"]);
    expect(h.poolRow(disk.poolId)?.layout).toBe("single");
  });
});
