import type { HostPartition, PoolAddition, StartPoolAdditionBody } from "@notlost/contracts";
import { fillPoolMember, getPool, insertPool, insertPoolAddition, listPoolMembers, updatePoolAddition } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { DiskHarness, type KnownDisk } from "./test-kit.ts";
import { runningScan } from "./testing.ts";
import { PoolAdditionError } from "./types.ts";

let h: DiskHarness;

const MiB = 1024 * 1024;
const GiB = 1024 * MiB;
const ZFS = "6A898CC3-1DD2-11B2-99A6-080020736631";
/** Where the Disk's free space starts: after Partition 3. */
const FREE_START = 700 * GiB;
/** The fake helper doesn't check the typed text: one apart from the old pool's name shows it is never written. */
const confirmation = { id: "5a0c2b8e-56a4-4a43-9d6f-0d4a4c1b2a11", typed: "typed-by-the-user" };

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

const adds = () => h.disks.poolAdditions;
const auditActions = () => h.audit.map((entry) => `${entry.action}:${entry.result}`);
const operations = () => h.client.calls.map((call) => call.split(" ")[0] ?? "");

function partition(number: number, startBytes: number, sizeBytes: number, fileSystem: string | null, label: string | null): HostPartition {
  return { number, uuid: `uuid-${String(number)}`, typeGuid: ZFS, startBytes, sizeBytes, fileSystem, label };
}

/**
 * The Disk `Photos`: its imported Pool on Partition 1, an empty Partition 2, a destroyed pool's Partition 3 and 300 GiB
 * free after it, on a GPT.
 */
function seedDisk({ imported = true } = {}): KnownDisk {
  const disk = h.add({
    imported,
    label: "Photos",
    // Apart from the GUIDs the fake host gives new pools.
    guid: "31001",
    hostMembers: [{ vdevGuid: "7001", disk: "sda", partitionUuid: "uuid-1", partitionNumber: 1, wholeDisk: false }],
  });
  fillPoolMember(h.database.db, disk.poolId, disk.id, { vdevGuid: "7001", partitionUuid: "uuid-1", partitionNumber: 1, wholeDisk: false });
  h.client.setLayout(disk.busId, {
    sizeBytes: 1000 * GiB,
    tableType: "gpt",
    partitions: [
      partition(1, MiB, 400 * GiB, "zfs_member", disk.poolName),
      partition(2, 400 * GiB + MiB, 100 * GiB, null, null),
      partition(3, 500 * GiB + MiB, 200 * GiB, "zfs_member", "old-backup"),
    ],
    freeSpaces: [{ startBytes: FREE_START, sizeBytes: 300 * GiB }],
  });
  h.client.setDestroyedLabel(disk.busId, 3, { name: "old-backup", guid: "4242" });
  return disk;
}

async function addedDisk(): Promise<KnownDisk> {
  const disk = seedDisk();
  await h.disks.ready;
  await tick(0);
  return disk;
}

const freeSpace = (sizeBytes: number | "rest" = 100 * GiB): StartPoolAdditionBody => ({
  space: { kind: "free-space", startBytes: FREE_START, sizeBytes },
  name: "fresh",
});

async function finished(addition: PoolAddition): Promise<PoolAddition> {
  let ended: PoolAddition | null = null;
  await until(() => {
    ended = adds().get(addition.id);
    expect(ended?.step).toMatch(/^(done|failed)$/u);
  });
  return ended ?? addition;
}

/** Starts an Add and waits for its end. */
async function addPool(diskId: string, body: StartPoolAdditionBody = freeSpace()): Promise<PoolAddition> {
  return finished(await adds().start(diskId, body));
}

async function refusal(diskId: string, body: StartPoolAdditionBody = freeSpace()): Promise<string> {
  const error: unknown = await adds()
    .start(diskId, body)
    .then(
      () => null,
      (failure: unknown) => failure,
    );
  expect(error).toBeInstanceOf(PoolAdditionError);
  return error instanceof PoolAdditionError ? error.code : "";
}

describe("Add a pool", () => {
  it("lists the Disk's spaces after waking its power only, with the stored Pool on its Partition", async () => {
    const disk = seedDisk();
    h.usb.addDevice({ busId: "9-9", vendor: "x", product: "y", serial: "z", blockDevices: ["sdz"] });
    await h.disks.ready;
    await h.disks.sleep(disk.id);
    await tick(0);
    h.client.calls.length = 0;

    const view = await adds().space(disk.id);

    expect(view).toEqual({
      diskId: disk.id,
      diskLabel: "Photos",
      busId: disk.busId,
      sizeBytes: 1000 * GiB,
      blocked: null,
      spaces: [
        { kind: "refused-partition", number: 1, sizeBytes: 400 * GiB, reason: "pool-label", found: disk.poolName, poolId: disk.poolId },
        { kind: "empty-partition", number: 2, sizeBytes: 100 * GiB },
        { kind: "destroyed-pool", number: 3, sizeBytes: 200 * GiB, oldPool: { name: "old-backup", guid: "4242" } },
        { kind: "free-space", startBytes: FREE_START, sizeBytes: 300 * GiB },
      ],
      pools: [{ id: disk.poolId, name: disk.poolName }],
      takenPoolNames: [disk.poolName],
    });
    expect(operations()).toContain("usb.bind");
    expect(operations()).not.toContain("pool.import");
    // The read powered the Disk on, so it sleeps again as its setting says.
    await until(() => {
      expect(operations()).toContain("usb.unbind");
    });
  });

  it("exports the Disk's Pools, writes a Partition into free space, creates and stores the Pool, imports them again", async () => {
    const disk = await addedDisk();
    const release = h.client.hold("disk.addPartition");

    const started = await adds().start(disk.id, freeSpace());

    expect(started).toMatchObject({
      diskId: disk.id,
      diskLabel: "Photos",
      step: "exporting",
      poolName: "fresh",
      space: { kind: "free-space", startBytes: FREE_START, sizeBytes: 100 * GiB },
      exportedPools: [{ guid: disk.guid, poolId: disk.poolId, name: disk.poolName, reimported: null, message: null }],
      poolId: null,
      error: null,
    });
    await until(() => {
      expect(adds().get(started.id)?.step).toBe("exported");
    });
    release();
    const ended = await finished(started);

    expect(ended).toMatchObject({
      step: "done",
      error: null,
      exportedPools: [{ guid: disk.guid, reimported: true, message: null }],
    });
    const pool = getPool(h.database.db, ended.poolId ?? "");
    expect(pool).toMatchObject({ name: "fresh", layout: "single" });
    expect(listPoolMembers(h.database.db, ended.poolId ?? "")).toMatchObject([
      { diskId: disk.id, partitionUuid: expect.any(String), partitionNumber: 4, wholeDisk: false, vdevGuid: expect.any(String) },
    ]);
    const steps = operations().filter((operation) =>
      ["pool.export", "disk.addPartition", "pool.create", "pool.import"].includes(operation),
    );
    expect(steps).toEqual(["pool.export", "disk.addPartition", "pool.create", "pool.import"]);
    expect(h.client.callsTo("pool.create")[0]).toContain(`"storedDisk":true`);
    expect(h.client.callsTo("pool.import")).toEqual([`pool.import {"guid":"${disk.guid}"}`]);
    expect(auditActions()).toEqual(["pool-add:succeeded"]);
    expect(h.audit[0]).toMatchObject({ disk: { id: disk.id, name: "Photos" }, pool: { id: ended.poolId, name: "fresh" } });
    expect(h.audit[0]?.detail).toContain("free space at");
    expect(h.audit[0]?.detail).toContain(`${disk.poolName} (GUID ${disk.guid}) imported again`);
  });

  it("wakes a sleeping Disk's power only, then lets it sleep as its setting says", async () => {
    const disk = seedDisk({ imported: false });
    await h.disks.ready;
    await tick(0);

    const ended = await addPool(disk.id);

    expect(ended).toMatchObject({ step: "done", exportedPools: [] });
    expect(h.client.callsTo("usb.bind")).toHaveLength(1);
    expect(h.client.callsTo("pool.import")).toEqual([]);

    await until(() => {
      expect(h.client.callsTo("usb.unbind")).toHaveLength(1);
    });
  });

  it("creates the Pool on an empty Partition without writing one", async () => {
    const disk = await addedDisk();

    const ended = await addPool(disk.id, { space: { kind: "empty-partition", number: 2 }, name: "fresh" });

    expect(ended.step).toBe("done");
    expect(operations()).not.toContain("disk.addPartition");
    expect(h.client.callsTo("pool.create")[0]).toContain(`"partition":2`);
    expect(listPoolMembers(h.database.db, ended.poolId ?? "")).toMatchObject([{ partitionNumber: 2, partitionUuid: "uuid-2" }]);
  });

  it("clears a destroyed pool's label with the confirmation first, and audits it without the typed text", async () => {
    const disk = await addedDisk();

    const ended = await addPool(disk.id, { space: { kind: "destroyed-pool", number: 3 }, name: "fresh", confirmation });

    expect(ended.step).toBe("done");
    expect(h.client.callsTo("partition.clearDestroyedPool")).toHaveLength(1);
    expect(auditActions()).toEqual(["partition-clear:succeeded", "pool-add:succeeded"]);
    expect(h.audit[0]).toMatchObject({ disk: { id: disk.id, name: "Photos" } });
    expect(h.audit[0]?.detail).toContain("Partition 3 (unique id uuid-3)");
    expect(h.audit[0]?.detail).toContain("old-backup (GUID 4242)");
    expect(h.audit[0]?.detail).toContain(`Confirmation ${confirmation.id}`);
    for (const entry of h.audit) expect(entry.detail).not.toContain(confirmation.typed);
  });
});

describe("Add a pool's failures, each imported again", () => {
  it("fails at the export, importing nothing it didn't export", async () => {
    const disk = await addedDisk();
    h.client.failNext("pool.export", new HelperError("CommandFailed", "pool is busy"));

    const ended = await addPool(disk.id);

    expect(ended).toMatchObject({ step: "failed", error: { code: "export-failed", message: "pool is busy" } });
    expect(operations()).not.toContain("disk.addPartition");
    expect(ended.exportedPools).toMatchObject([{ guid: disk.guid, reimported: true }]);
    // Saved on the Pool as Export saves it, so a Pool left imported with its datasets unmounted says why.
    expect(getPool(h.database.db, disk.poolId)).toMatchObject({ problemCode: "export-failed", problemMessage: "pool is busy" });
    expect(auditActions()).toEqual(["pool-add:failed"]);
    expect(h.audit[0]?.detail).toContain("pool is busy");
  });

  it.each([
    ["partition", "disk.addPartition", freeSpace(), "partition-failed", ["pool-add:failed"]],
    [
      "clear",
      "partition.clearDestroyedPool",
      { space: { kind: "destroyed-pool", number: 3 }, name: "fresh", confirmation },
      "clear-failed",
      ["partition-clear:failed", "pool-add:failed"],
    ],
    ["create", "pool.create", freeSpace(), "create-failed", ["pool-add:failed"]],
  ] as const)("fails at the %s and imports the exported Pools again", async (_step, operation, body, code, audited) => {
    const disk = await addedDisk();
    h.client.hostFailsNext(operation, "the host said no");

    const ended = await addPool(disk.id, body);

    expect(ended).toMatchObject({ step: "failed", poolId: null, error: { code, message: "the host said no" } });
    expect(h.client.callsTo("pool.import")).toEqual([`pool.import {"guid":"${disk.guid}"}`]);
    expect(ended.exportedPools).toMatchObject([{ guid: disk.guid, reimported: true, message: null }]);
    expect(auditActions()).toEqual(audited);
    for (const entry of h.audit) expect(entry.detail).not.toContain(confirmation.typed);
  });

  it("fails at storing the Pool and imports the exported Pools again", async () => {
    const disk = await addedDisk();
    const spy = vi.spyOn(h.database.db, "transaction").mockImplementationOnce(() => {
      throw new Error("disk I/O error");
    });

    const ended = await addPool(disk.id);
    spy.mockRestore();

    expect(ended).toMatchObject({ step: "failed", poolId: null, error: { code: "create-failed", message: "disk I/O error" } });
    expect(h.client.callsTo("pool.import")).toHaveLength(1);
  });

  it("maps the helper's refusals in the Add to their codes", async () => {
    const disk = await addedDisk();
    h.client.failNext("pool.create", new HelperError("NotAllowed", "/fresh holds files", { reason: "folder-not-empty" }));

    const ended = await addPool(disk.id);

    expect(ended).toMatchObject({ step: "failed", error: { code: "folder-not-empty" } });
    expect(h.client.callsTo("pool.import")).toHaveLength(1);
  });

  it("maps a stale confirmation, with no partition-clear entry", async () => {
    const disk = await addedDisk();
    h.client.failNext(
      "partition.clearDestroyedPool",
      new HelperError("NotAllowed", "The confirmation is stale.", { reason: "confirmation-stale" }),
    );

    const ended = await addPool(disk.id, { space: { kind: "destroyed-pool", number: 3 }, name: "fresh", confirmation });

    expect(ended).toMatchObject({ step: "failed", error: { code: "confirmation-stale" } });
    expect(auditActions()).toEqual(["pool-add:failed"]);
  });

  it("gives a Pool it can't import again the failed problem, so it shows as not imported", async () => {
    const disk = await addedDisk();
    h.client.failNext("pool.import", new HelperError("CommandFailed", "cannot import: I/O error"));

    const ended = await addPool(disk.id);

    expect(ended).toMatchObject({
      step: "done",
      exportedPools: [{ guid: disk.guid, reimported: false, message: "cannot import: I/O error" }],
    });
    expect(h.poolRow(disk.poolId)).toMatchObject({ problemCode: "failed" });
    expect(h.poolRow(disk.poolId)?.problemMessage).toContain("cannot import: I/O error");
    expect(h.audit.at(-1)?.detail).toContain("not imported again: cannot import: I/O error");
  });
});

describe("Add a pool's refusals", () => {
  it("refuses an unknown or unplugged Disk", async () => {
    const disk = await addedDisk();
    expect(await refusal("nope")).toBe("not-found");
    h.usb.removeDevice(disk.busId);
    expect(await refusal(disk.id)).toBe("not-found");
    expect((await adds().space(disk.id)).blocked).toBe("not-found");
  });

  it("refuses a Disk with no GPT, a Whole-disk Pool or no space", async () => {
    const disk = await addedDisk();
    h.client.setLayout(disk.busId, { sizeBytes: 1000 * GiB, tableType: "dos", partitions: [] });
    expect(await refusal(disk.id)).toBe("wrong-table");
    h.client.setLayout(disk.busId, {
      sizeBytes: 1000 * GiB,
      tableType: "gpt",
      partitions: [partition(1, MiB, 400 * GiB, "zfs_member", disk.poolName)],
    });
    expect(await refusal(disk.id)).toBe("no-space");
    const whole = h.add({ imported: true });
    await tick(5000);
    expect(await refusal(whole.id)).toBe("whole-disk-pool");
  });

  it("refuses while a Pool on the Disk is used, as Export is", async () => {
    const disk = await addedDisk();
    const run = h.disks.leases.acquireRun(disk.poolId, { runId: "run-1", keepAwake: false });
    expect(await refusal(disk.id)).toBe("run-active");
    h.disks.leases.release(run);
    const browse = h.disks.leases.acquireBrowse(disk.poolId, { sessionId: "s1", onEnd: () => undefined });
    expect(await refusal(disk.id)).toBe("browsing");
    h.disks.leases.release(browse);
    for (const [kind, code] of [
      ["scrub", "scrub-running"],
      ["resilver", "resilvering"],
    ] as const) {
      h.client.setScan(disk.poolName, runningScan(kind));
      await tick(6000);
      await h.disks.poolStatus(disk.poolId);
      expect(await refusal(disk.id)).toBe(code);
      h.client.setScan(disk.poolName, null);
      await tick(6000);
      await h.disks.poolStatus(disk.poolId);
    }
    expect(h.audit).toEqual([]);
    expect(operations()).not.toContain("pool.export");
  });

  it("refuses while a Pool on the Disk is open read-only", async () => {
    const disk = h.add({
      imported: true,
      readOnly: true,
      hostMembers: [{ vdevGuid: "7001", disk: "sda", partitionUuid: "uuid-1", partitionNumber: 1, wholeDisk: false }],
    });
    h.client.setLayout(disk.busId, { tableType: "gpt", freeSpaces: [{ startBytes: FREE_START, sizeBytes: 300 * GiB }] });
    await h.disks.ready;
    await tick(0);

    expect(await refusal(disk.id)).toBe("read-only");
  });

  it("refuses while a mirror disk flow or another Add holds the Disk", async () => {
    const disk = await addedDisk();
    await h.disks.mirrorDisks.start(disk.poolId, { mode: "add" });
    expect(await refusal(disk.id)).toBe("busy");
    h.disks.mirrorDisks.leave(disk.poolId);
    const unfinished = insertPoolAddition(
      h.database.db,
      { id: "a-1", diskId: disk.id, space: { kind: "empty-partition", number: 2 }, poolName: "other", exportedPools: [] },
      new Date().toISOString(),
    );
    expect(await refusal(disk.id)).toBe("busy");
    updatePoolAddition(h.database.db, unfinished.id, { step: "failed" }, new Date().toISOString());
  });

  it("lets a sleeping Disk it powered on sleep again when it refuses", async () => {
    const disk = seedDisk({ imported: false });
    await h.disks.ready;
    await tick(0);

    expect(await refusal(disk.id, { ...freeSpace(), name: disk.poolName })).toBe("name-taken");

    expect(h.client.callsTo("usb.bind")).toHaveLength(1);
    await until(() => {
      expect(h.client.callsTo("usb.unbind")).toHaveLength(1);
    });
  });

  it("refuses a name taken on the host", async () => {
    const disk = await addedDisk();
    expect(await refusal(disk.id, { ...freeSpace(), name: disk.poolName })).toBe("name-taken");
  });

  it("refuses a space the Disk doesn't offer now", async () => {
    const disk = await addedDisk();
    expect(await refusal(disk.id, { space: { kind: "free-space", startBytes: MiB, sizeBytes: "rest" }, name: "fresh" })).toBe(
      "space-not-free",
    );
    expect(await refusal(disk.id, freeSpace(10 * MiB))).toBe("space-too-small");
    expect(await refusal(disk.id, freeSpace(301 * GiB))).toBe("space-not-free");
    expect(await refusal(disk.id, { space: { kind: "empty-partition", number: 1 }, name: "fresh" })).toBe("partition-not-free");
    expect(await refusal(disk.id, { space: { kind: "destroyed-pool", number: 2 }, name: "fresh" })).toBe("partition-not-free");
  });

  it("refuses a destroyed pool's Partition without a confirmation", async () => {
    const disk = await addedDisk();
    expect(await refusal(disk.id, { space: { kind: "destroyed-pool", number: 3 }, name: "fresh" })).toBe("confirmation-required");
  });

  it("maps the helper's refusals of the read", async () => {
    const disk = await addedDisk();
    h.client.refuseDisk(disk.busId, { reason: "target-system", message: "A system pool is on it." });
    expect(await refusal(disk.id)).toBe("target-system");
    h.client.refuseDisk(disk.busId, null);
    h.client.knowStoredDisks(() => false);
    expect(await refusal(disk.id)).toBe("not-stored");
    h.client.setUnavailable(true);
    expect(await refusal(disk.id)).toBe("helper-unavailable");
    h.client.setUnavailable(false);
    expect(h.audit).toEqual([]);
  });
});

/** An Add cut short after its export: the Disk's Pool exported on the host. */
function cutShort(disk: KnownDisk, step: "exported" | "pool-created"): void {
  h.zfsHost.addPool({
    name: "fresh",
    guid: "6006",
    imported: true,
    devices: ["sda"],
    members: [{ vdevGuid: "6007", disk: "sda", partitionUuid: "uuid-2", partitionNumber: 2, wholeDisk: false }],
  });
  const now = new Date().toISOString();
  const row = insertPoolAddition(
    h.database.db,
    {
      id: "a-1",
      diskId: disk.id,
      space: { kind: "empty-partition", number: 2 },
      poolName: "fresh",
      exportedPools: [{ guid: disk.guid, poolId: disk.poolId, name: disk.poolName, reimported: null, message: null }],
    },
    now,
  );
  if (step === "pool-created") {
    insertPool(h.database.db, { id: "p-new", name: "fresh", guid: "6006", layout: "single" }, [], now);
    updatePoolAddition(h.database.db, row.id, { step, poolId: "p-new" }, now);
  } else {
    updatePoolAddition(h.database.db, row.id, { step }, now);
  }
}

describe("Add a pool after a restart", () => {
  it("imports the exported Pools again and ends done when its Pool is stored", async () => {
    const disk = seedDisk();
    await h.zfsHost.fileSystem.exportPool(disk.poolName);
    cutShort(disk, "pool-created");

    await h.disks.ready;
    await until(() => {
      expect(adds().get("a-1")?.step).toBe("done");
    });

    expect(h.client.callsTo("pool.import")).toEqual([`pool.import {"guid":"${disk.guid}"}`]);
    expect(adds().get("a-1")?.exportedPools).toMatchObject([{ reimported: true }]);
    expect(auditActions()).toEqual(["pool-add:succeeded"]);
  });

  it("ends failed and interrupted when its Pool isn't stored", async () => {
    const disk = seedDisk();
    await h.zfsHost.fileSystem.exportPool(disk.poolName);
    cutShort(disk, "exported");

    await h.disks.ready;
    await until(() => {
      expect(adds().get("a-1")?.step).toBe("failed");
    });

    expect(adds().get("a-1")).toMatchObject({ poolId: null, error: { code: "interrupted" }, exportedPools: [{ reimported: true }] });
    expect(h.client.callsTo("pool.import")).toHaveLength(1);
  });

  it("goes on when the helper connects again after it was gone at the re-import", async () => {
    const disk = await addedDisk();
    h.client.failNext("pool.import", new HelperUnavailable("The helper is down."));

    const started = await adds().start(disk.id, freeSpace());
    await until(() => {
      expect(adds().get(started.id)).toMatchObject({ step: "reimporting", poolId: expect.any(String) });
    });
    h.client.setUnavailable(true);
    await tick(6000);
    h.client.setUnavailable(false);
    await tick(6000);

    expect(await finished(started)).toMatchObject({ step: "done", exportedPools: [{ reimported: true }] });
  });

  it("tries the re-import again on a later pass when the helper didn't answer it in time", async () => {
    const disk = await addedDisk();
    h.client.failNext("pool.import", new HelperUnavailable("The helper did not answer in time."));

    const ended = await addPool(disk.id);

    expect(ended).toMatchObject({ step: "done", exportedPools: [{ reimported: true }] });
    expect(h.client.callsTo("pool.import")).toHaveLength(2);
    expect(auditActions()).toEqual(["pool-add:succeeded"]);
  });
});
