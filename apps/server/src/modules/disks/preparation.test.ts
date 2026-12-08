import type { DiskPreparation, PreparationCandidate } from "@notlost/contracts";
import { auditEntries } from "@notlost/core";
import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import { startTestServer, type TestServer } from "../../test-support.ts";
import { seedDisk } from "./test-kit.ts";
import { toPreparationError } from "./preparation.ts";
import { createFakeHelperClient, type FakeHelperClient } from "./testing.ts";

const MiB = 1024 * 1024;
const GB = 1_000_000_000;

let server: TestServer;
let usb: FakeUsbPort;
let zfsHost: FakeZfsHost;
let helper: FakeHelperClient;

beforeEach(async () => {
  usb = new FakeUsbPort();
  zfsHost = new FakeZfsHost();
  helper = createFakeHelperClient({ usb, zfsHost });
  server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
  await server.signIn();
});

afterEach(async () => {
  await server.app.close();
});

/** A USB disk that isn't added: 100 GB, unbound until something binds it. */
function plug(busId = "2-1", seed: { readonly serial?: string; readonly bound?: boolean; readonly blockDevices?: string[] } = {}): void {
  usb.addDevice({
    busId,
    vendor: "0781",
    product: "5583",
    serial: seed.serial ?? `S-${busId}`,
    bound: seed.bound ?? false,
    blockDevices: seed.blockDevices ?? ["sdb"],
    model: "Extreme SSD",
    sizeBytes: 100 * GB,
  });
}

const refusal = (reason: "folder-not-empty" | "name-taken" | "target-in-use") =>
  new HelperError("NotAllowed", `Refused: ${reason}.`, { reason });

const audit = () => server.app.database.db.select().from(auditEntries).all();

const view = async (busId = "2-1"): Promise<DiskPreparation> => {
  const response = await server.request({ method: "GET", url: `/api/disk-preparations/${busId}` });
  expect(response.statusCode).toBe(200);
  return response.json<DiskPreparation>();
};

const post = (path: string, payload: object, busId = "2-1") =>
  server.request({ method: "POST", url: `/api/disk-preparations/${busId}${path}`, payload });

async function confirmation(operation: "disk.wipe" | "pool.destroy", target: string): Promise<{ id: string; typed: string }> {
  const response = await server.request({ method: "POST", url: "/api/confirmations", payload: { operation, target } });
  expect(response.statusCode).toBe(200);
  const issued = response.json<{ confirmationId: string; phrase: string }>();
  return { id: issued.confirmationId, typed: issued.phrase };
}

/** Opens the disk's preparation, which binds it, then wipes it with a fresh confirmation. */
async function wipe(busId = "2-1") {
  await view(busId);
  return post("/wipe", { confirmation: await confirmation("disk.wipe", busId) }, busId);
}

/** Wipes the disk, writes two partitions and creates a pool on each. */
async function prepareTwoPools(): Promise<DiskPreparation> {
  expect((await wipe()).statusCode).toBe(200);
  expect((await post("/partitions", { partitions: [{ sizeBytes: 10 * 1024 * MiB }, { sizeBytes: "rest" }] })).statusCode).toBe(200);
  const pools = await post("/pools", {
    pools: [
      { partition: 1, name: "fast" },
      { partition: 2, name: "bulk" },
    ],
  });
  expect(pools.statusCode).toBe(200);
  return pools.json<DiskPreparation>();
}

describe("Pick a disk", () => {
  it("lists every USB disk with what is on it, binding an unbound one to read it and unbinding it again", async () => {
    plug("2-1");
    plug("2-2", { blockDevices: ["sdc"], bound: true });
    zfsHost.addPool({ name: "old-backup", imported: false, devices: ["sdc"] });
    plug("2-3", { blockDevices: ["sdd"] });
    seedDisk(server.app.database.db, {
      id: "d1",
      serial: "S-2-3",
      busId: "2-3",
      poolName: "tank",
      guid: "77",
      poolId: "p1",
      label: "Backup A",
    });
    plug("2-4", { blockDevices: ["sde"] });
    helper.refuseDisk("2-4", { reason: "target-in-use", message: "sde1 is mounted at /media/usb." });
    plug("2-5", { blockDevices: ["sdf"] });
    helper.refuseDisk("2-5", { reason: "target-system", message: "sdf holds the system." });

    const response = await server.request({ method: "GET", url: "/api/disk-preparations/candidates" });

    expect(response.statusCode).toBe(200);
    const candidates = response.json<{ candidates: PreparationCandidate[] }>().candidates;
    const byBus = Object.fromEntries(candidates.map((candidate) => [candidate.busId, candidate]));
    expect(byBus["2-1"]).toEqual({
      busId: "2-1",
      vendor: "0781",
      product: "5583",
      serial: "S-2-1",
      model: "Extreme SSD",
      sizeBytes: 100 * GB,
      layout: { empty: true, partitions: 0, fileSystems: [], pools: [] },
      blocked: null,
    });
    expect(byBus["2-2"]?.layout).toEqual({ empty: false, partitions: 1, fileSystems: [], pools: ["old-backup"] });
    expect(byBus["2-3"]).toMatchObject({ layout: null, blocked: { reason: "added", diskId: "d1", label: "Backup A" } });
    expect(byBus["2-4"]).toMatchObject({ layout: null, blocked: { reason: "target-in-use", message: "sde1 is mounted at /media/usb." } });
    expect(byBus["2-5"]).toMatchObject({ layout: null, blocked: { reason: "target-system" } });
    expect(await usb.status("2-1")).toBe("unbound");
    expect(helper.callsTo("disk.readLayout").some((call) => call.includes("2-3"))).toBe(false);
  });
});

describe("the whole flow", () => {
  it("wipes, partitions, creates the pools and adds the disk, which then sleeps", async () => {
    plug();
    zfsHost.addPool({ name: "old-backup", imported: false, devices: ["sdb"] });
    const events: DiskPreparation[] = [];
    server.app.services.disks.preparations.onChange((preparation) => events.push(preparation));

    const first = await view();
    expect(first).toMatchObject({ step: "wipe", beingPrepared: false, startAgain: false, diskGone: false, poolsFound: ["old-backup"] });
    expect(first.disk).toEqual({ vendor: "0781", product: "5583", serial: "S-2-1", model: "Extreme SSD", sizeBytes: 100 * GB });

    const wiped = await wipe();
    expect(wiped.statusCode).toBe(200);
    expect(wiped.json()).toMatchObject({
      step: "partitions",
      beingPrepared: true,
      wiped: { partitions: 1, pools: ["old-backup"] },
      poolsFound: [],
    });

    const partitions = await post("/partitions", { partitions: [{ sizeBytes: 10 * 1024 * MiB }, { sizeBytes: "rest" }] });
    expect(partitions.json()).toMatchObject({
      step: "pools",
      wholeDisk: false,
      pools: [
        { partition: 1, sizeBytes: 10 * 1024 * MiB, name: null, status: "waiting", guid: null },
        { partition: 2, name: null, status: "waiting" },
      ],
    });

    const pools = await post("/pools", {
      pools: [
        { partition: 1, name: "fast" },
        { partition: 2, name: "bulk" },
      ],
    });
    const created = pools.json<DiskPreparation>();
    expect(created).toMatchObject({ step: "add", activity: null });
    expect(created.pools.map((pool) => [pool.name, pool.status])).toEqual([
      ["fast", "created"],
      ["bulk", "created"],
    ]);
    expect(created.createdPools.map((pool) => pool.name)).toEqual(["fast", "bulk"]);
    expect(created.takenPoolNames).toEqual(expect.arrayContaining(["fast", "bulk"]));
    // Each row went from Creating to Created on the event stream.
    const rowStates = events.map((event) => event.pools.map((pool) => pool.status).join(","));
    expect(rowStates).toEqual(expect.arrayContaining(["creating,waiting", "created,creating", "created,created"]));

    const add = await post("/add", { label: "Backup C" });
    expect(add.statusCode).toBe(202);
    await vi.waitFor(async () => {
      expect((await view()).addition).toMatchObject({ status: "added" });
    });
    const done = await view();
    expect(done.step).toBe("add");
    const diskId = done.addition?.diskId ?? "";
    const disk = server.app.services.disks.get(diskId);
    expect(disk).toMatchObject({ label: "Backup C" });
    expect(disk?.pools.map((pool) => pool.name).toSorted()).toEqual(["bulk", "fast"]);
    // It sleeps as its setting says: its Pools exported, the disk unbound.
    await vi.waitFor(async () => {
      expect(server.app.services.disks.state(diskId).power).toBe("asleep");
      expect(await usb.status("2-1")).toBe("unbound");
    });
    expect(audit().map((entry) => [entry.action, entry.result])).toEqual([["disk-wipe", "succeeded"]]);
  });

  it("goes straight to Pools for the Whole disk and writes no partition table", async () => {
    plug();
    await wipe();

    const whole = await post("/partitions", { layout: "whole" });

    expect(whole.json()).toMatchObject({
      step: "pools",
      wholeDisk: true,
      pools: [{ partition: "whole", sizeBytes: 100 * GB, name: null, status: "waiting" }],
    });
    expect(helper.callsTo("disk.writePartitionTable")).toEqual([]);
    const pools = await post("/pools", { pools: [{ partition: "whole", name: "backup" }] });
    expect(pools.json()).toMatchObject({ step: "add", pools: [{ partition: "whole", name: "backup", status: "created" }] });
  });
});

describe("Pools", () => {
  it("shows a failed pool with the host's message, and Try again retries only the failed ones", async () => {
    plug();
    await wipe();
    await post("/partitions", { partitions: [{ sizeBytes: 10 * 1024 * MiB }, { sizeBytes: "rest" }] });
    helper.hostFailsNext("pool.create", "cannot create 'bulk': I/O error");
    const body = {
      pools: [
        { partition: 1, name: "fast" },
        { partition: 2, name: "bulk" },
      ],
    };

    const first = (await post("/pools", body)).json<DiskPreparation>();
    expect(first.step).toBe("pools");
    expect(first.pools.map((pool) => [pool.name, pool.status, pool.message])).toEqual([
      ["fast", "failed", "cannot create 'bulk': I/O error"],
      ["bulk", "created", null],
    ]);
    expect(first.activity).toEqual({ step: "pools", status: "failed", message: "cannot create 'bulk': I/O error" });

    const again = (await post("/pools", body)).json<DiskPreparation>();
    expect(again.pools.map((pool) => pool.status)).toEqual(["created", "created"]);
    expect(helper.callsTo("pool.create")).toHaveLength(3);
    expect(helper.callsTo("pool.create").filter((call) => call.includes('"bulk"'))).toHaveLength(1);
  });

  it("fails the row with what to do when the pool's folder holds files, and maps the helper's refusals", async () => {
    plug();
    await wipe();
    await post("/partitions", { partitions: [{ sizeBytes: 10 * 1024 * MiB }, { sizeBytes: "rest" }] });
    helper.failNext(
      "pool.create",
      new HelperError("NotAllowed", "A folder with files is already there: /etc", { reason: "folder-not-empty" }),
    );

    const response = await post("/pools", { pools: [{ partition: 1, name: "etc" }] });

    expect(response.statusCode).toBe(200);
    const after = response.json<DiskPreparation>();
    const message = "A folder with files is already there: /etc. Pool etc would mount there: pick another name.";
    expect(after.pools.map((pool) => [pool.name, pool.status, pool.message])).toEqual([
      ["etc", "failed", message],
      [null, "waiting", null],
    ]);
    expect(after.activity).toEqual({ step: "pools", status: "failed", message });

    expect(toPreparationError(refusal("folder-not-empty")).code).toBe("target-in-use");
    expect(toPreparationError(refusal("name-taken")).code).toBe("name-taken");
    expect(toPreparationError(refusal("target-in-use")).code).toBe("target-in-use");
  });

  it("refuses a duplicate name, a name taken on the host, and a name ZFS keeps for itself", async () => {
    plug();
    zfsHost.addPool({ name: "tank", imported: true, devices: ["sdz"] });
    await wipe();
    await post("/partitions", { partitions: [{ sizeBytes: 10 * 1024 * MiB }, { sizeBytes: "rest" }] });

    const twice = await post("/pools", {
      pools: [
        { partition: 1, name: "a" },
        { partition: 2, name: "a" },
      ],
    });
    expect([twice.statusCode, twice.json<{ code: string }>().code]).toEqual([400, "duplicate-name"]);
    const taken = await post("/pools", { pools: [{ partition: 1, name: "tank" }] });
    expect([taken.statusCode, taken.json<{ code: string }>().code]).toEqual([409, "name-taken"]);
    const reserved = await post("/pools", { pools: [{ partition: 1, name: "mirror2" }] });
    expect([reserved.statusCode, reserved.json<{ code: string }>().code]).toEqual([400, "invalid-name"]);
    expect(helper.callsTo("pool.create")).toEqual([]);
  });
});

describe("Partitions", () => {
  it("checks the sizes against the disk before writing anything", async () => {
    plug();
    await wipe();

    const tooBig = await post("/partitions", { partitions: [{ sizeBytes: 60 * 1024 * MiB }, { sizeBytes: 60 * 1024 * MiB }] });
    expect([tooBig.statusCode, tooBig.json<{ code: string }>().code]).toEqual([400, "invalid-partitions"]);
    const notMiB = await post("/partitions", { partitions: [{ sizeBytes: MiB + 1 }] });
    expect([notMiB.statusCode, notMiB.json<{ code: string }>().code]).toEqual([400, "invalid-partitions"]);
    const restFirst = await post("/partitions", { partitions: [{ sizeBytes: "rest" }, { sizeBytes: MiB }] });
    expect([restFirst.statusCode, restFirst.json<{ code: string }>().code]).toEqual([400, "invalid-partitions"]);
    const noRoomForRest = await post("/partitions", {
      partitions: [{ sizeBytes: Math.floor((100 * GB) / MiB) * MiB }, { sizeBytes: "rest" }],
    });
    expect(noRoomForRest.statusCode).toBe(400);
    expect(helper.callsTo("disk.writePartitionTable")).toEqual([]);
  });

  it("refuses a disk that isn't being prepared, and shows the host's failure", async () => {
    plug();
    const notWiped = await post("/partitions", { partitions: [{ sizeBytes: "rest" }] });
    expect([notWiped.statusCode, notWiped.json<{ code: string }>().code]).toEqual([409, "not-prepared"]);

    await wipe();
    helper.hostFailsNext("disk.writePartitionTable", "sgdisk: could not write");
    const failed = await post("/partitions", { partitions: [{ sizeBytes: "rest" }] });
    expect([failed.statusCode, failed.json()]).toEqual([502, { code: "partitions-failed", message: "sgdisk: could not write" }]);
    expect((await view()).activity).toEqual({ step: "partitions", status: "failed", message: "sgdisk: could not write" });
  });

  it("goes back from Pools to Partitions after Whole disk, which wrote nothing, and then takes other partitions", async () => {
    plug();
    await wipe();
    await post("/partitions", { layout: "whole" });

    const back = await post("/partitions/back", {});

    expect(back.statusCode).toBe(200);
    expect(back.json()).toMatchObject({ step: "partitions", wholeDisk: false, pools: [], activity: null });
    expect(await view()).toMatchObject({ step: "partitions", pools: [] });
    const partitions = await post("/partitions", { partitions: [{ sizeBytes: 10 * 1024 * MiB }, { sizeBytes: "rest" }] });
    expect(partitions.json()).toMatchObject({ step: "pools", wholeDisk: false, pools: [{ partition: 1 }, { partition: 2 }] });
  });

  it("refuses to go back once the partitions are written or a pool is created, changing nothing", async () => {
    plug();
    await wipe();
    await post("/partitions", { partitions: [{ sizeBytes: 10 * 1024 * MiB }, { sizeBytes: "rest" }] });

    const written = await post("/partitions/back", {});
    expect([written.statusCode, written.json<{ code: string }>().code]).toEqual([409, "not-prepared"]);
    expect(written.json<{ message: string }>().message).toMatch(/Wipe it again/);
    expect(await view()).toMatchObject({ step: "pools", activity: null, pools: [{ partition: 1 }, { partition: 2 }] });

    await wipe();
    await post("/partitions", { layout: "whole" });
    await post("/pools", { pools: [{ partition: "whole", name: "backup" }] });
    const created = await post("/partitions/back", {});
    expect([created.statusCode, created.json<{ code: string }>().code]).toEqual([409, "not-prepared"]);
    expect(await view()).toMatchObject({ step: "add", wholeDisk: true });
  });
});

describe("Wipe and its audit", () => {
  it("writes the disk by what can't be looked up later on success", async () => {
    plug();
    zfsHost.addPool({ name: "old-backup", imported: false, devices: ["sdb"] });
    await view();
    const confirm = await confirmation("disk.wipe", "2-1");

    await post("/wipe", { confirmation: confirm });

    const [entry] = audit();
    expect(entry).toMatchObject({ action: "disk-wipe", result: "succeeded", diskId: null, poolId: null });
    expect(entry?.detail).toBe(
      `Wiped USB disk Extreme SSD (100 GB) on USB port 2-1, fingerprint 0781:5583:S-2-1: 1 partition and 1 pool (old-backup) removed. Confirmation ${confirm.id}.`,
    );
  });

  it("answers 502 and writes a failed entry when the host's commands failed, or the helper says a command ran", async () => {
    plug();
    helper.hostFailsNext("disk.wipe", "wipefs: device busy");
    const failed = await wipe();
    expect([failed.statusCode, failed.json()]).toEqual([502, { code: "wipe-failed", message: "wipefs: device busy" }]);

    helper.failNext("disk.wipe", new HelperError("TimedOut", "disk.wipe timed out."));
    const timedOut = await wipe();
    expect([timedOut.statusCode, timedOut.json<{ code: string }>().code]).toEqual([502, "wipe-failed"]);

    expect(audit().map((entry) => [entry.action, entry.result])).toEqual([
      ["disk-wipe", "failed"],
      ["disk-wipe", "failed"],
    ]);
    expect(audit()[0]?.detail).toContain("failed: wipefs: device busy It was to remove 0 partitions and 0 pools.");
    expect((await view()).step).toBe("wipe");
  });

  it("writes no entry for a refusal before any command", async () => {
    plug();
    helper.failNext("disk.wipe", new HelperError("NotAllowed", "The typed text doesn't match.", { reason: "confirmation-mismatch" }));
    const mismatch = await wipe();
    expect([mismatch.statusCode, mismatch.json<{ code: string }>().code]).toEqual([409, "confirmation-mismatch"]);

    helper.refuseDisk("2-1", { reason: "target-in-use", message: "sdb1 is mounted at /media/usb." });
    const inUse = await post("/wipe", { confirmation: { id: crypto.randomUUID(), typed: "x" } });
    expect([inUse.statusCode, inUse.json<{ code: string }>().code]).toEqual([409, "target-in-use"]);

    expect(audit()).toEqual([]);
    expect(helper.isBeingPrepared("2-1")).toBe(false);
  });

  it("refuses an added disk, and a disk gone", async () => {
    plug();
    seedDisk(server.app.database.db, { id: "d1", serial: "S-2-1", busId: "2-1", poolName: "tank", guid: "77", poolId: "p1" });
    const added = await post("/wipe", { confirmation: { id: crypto.randomUUID(), typed: "x" } });
    expect([added.statusCode, added.json<{ code: string }>().code]).toEqual([409, "already-added"]);
    const gone = await post("/wipe", { confirmation: { id: crypto.randomUUID(), typed: "x" } }, "9-9");
    expect([gone.statusCode, gone.json<{ code: string }>().code]).toEqual([404, "not-found"]);
    expect(helper.callsTo("disk.wipe")).toEqual([]);
  });
});

describe("Back out", () => {
  it("destroys a pool this preparation created, with its audit entry", async () => {
    plug();
    const prepared = await prepareTwoPools();
    const fast = prepared.createdPools.find((pool) => pool.name === "fast");
    const confirm = await confirmation("pool.destroy", "fast");

    const response = await post("/pools/destroy", { pool: "fast", confirmation: confirm });

    expect(response.statusCode).toBe(200);
    const after = response.json<DiskPreparation>();
    expect(after.step).toBe("pools");
    expect(after.createdPools.map((pool) => pool.name)).toEqual(["bulk"]);
    expect(after.pools.map((pool) => [pool.name, pool.status])).toEqual([
      ["fast", "waiting"],
      ["bulk", "created"],
    ]);
    const entry = audit().at(-1);
    expect(entry).toMatchObject({ action: "pool-destroy", result: "succeeded", diskId: null, poolId: null });
    expect(entry?.detail).toBe(
      `Destroyed pool fast (GUID ${fast?.guid ?? ""}), created by Prepare a disk on USB disk Extreme SSD (USB port 2-1). Confirmation ${confirm.id}.`,
    );
  });

  it("creates a pool again on the partition it backed out, under the same name", async () => {
    plug();
    await prepareTwoPools();
    expect((await post("/pools/destroy", { pool: "fast", confirmation: await confirmation("pool.destroy", "fast") })).statusCode).toBe(200);

    const again = await post("/pools", { pools: [{ partition: 1, name: "fast" }] });

    expect(again.statusCode).toBe(200);
    const after = again.json<DiskPreparation>();
    expect(after).toMatchObject({ step: "add", activity: null });
    expect(after.pools.map((pool) => [pool.name, pool.status])).toEqual([
      ["fast", "created"],
      ["bulk", "created"],
    ]);
    expect(after.createdPools.map((pool) => pool.name).toSorted()).toEqual(["bulk", "fast"]);
  });

  it("creates the Whole disk pool again once it is backed out", async () => {
    plug();
    await wipe();
    await post("/partitions", { layout: "whole" });
    await post("/pools", { pools: [{ partition: "whole", name: "backup" }] });
    expect((await post("/pools/destroy", { pool: "backup", confirmation: await confirmation("pool.destroy", "backup") })).statusCode).toBe(
      200,
    );

    const again = await post("/pools", { pools: [{ partition: "whole", name: "backup" }] });

    expect(again.json()).toMatchObject({ step: "add", pools: [{ partition: "whole", name: "backup", status: "created" }] });
  });

  it("refuses a pool the preparation didn't create, without asking the helper", async () => {
    plug();
    zfsHost.addPool({ name: "tank", imported: true, devices: ["sdz"] });
    await prepareTwoPools();

    const response = await post("/pools/destroy", { pool: "tank", confirmation: { id: crypto.randomUUID(), typed: "tank" } });

    expect([response.statusCode, response.json<{ code: string }>().code]).toEqual([409, "not-created-here"]);
    expect(helper.callsTo("pool.destroy")).toEqual([]);
    expect(audit().filter((entry) => entry.action === "pool-destroy")).toEqual([]);
  });

  it("audits a failed destroy, and writes nothing for a confirmation refusal", async () => {
    plug();
    await prepareTwoPools();
    helper.hostFailsNext("pool.destroy", "cannot destroy 'fast': pool is busy");
    const failed = await post("/pools/destroy", { pool: "fast", confirmation: await confirmation("pool.destroy", "fast") });
    expect([failed.statusCode, failed.json()]).toEqual([502, { code: "destroy-failed", message: "cannot destroy 'fast': pool is busy" }]);

    helper.failNext("pool.destroy", new HelperError("NotAllowed", "Expired.", { reason: "confirmation-expired" }));
    const expired = await post("/pools/destroy", { pool: "fast", confirmation: { id: crypto.randomUUID(), typed: "fast" } });
    expect([expired.statusCode, expired.json<{ code: string }>().code]).toEqual([409, "confirmation-expired"]);

    expect(
      audit()
        .filter((entry) => entry.action === "pool-destroy")
        .map((entry) => entry.result),
    ).toEqual(["failed"]);
  });
});

describe("resuming", () => {
  it("goes on at the first step not done, read from the host after a server restart", async () => {
    plug();
    await wipe();
    await server.app.close();
    // A new server keeps nothing in memory; the helper still knows the disk is being prepared.
    server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
    await server.signIn();
    expect(await view()).toMatchObject({ step: "partitions", beingPrepared: true, startAgain: false });

    await post("/partitions", { partitions: [{ sizeBytes: 10 * 1024 * MiB }, { sizeBytes: "rest" }] });
    await server.app.close();
    server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
    await server.signIn();
    const pools = await view();
    expect(pools).toMatchObject({ step: "pools", wholeDisk: false });
    expect(pools.pools.map((pool) => [pool.partition, pool.status])).toEqual([
      [1, "waiting"],
      [2, "waiting"],
    ]);

    await post("/pools", { pools: [{ partition: 1, name: "fast" }] });
    await server.app.close();
    server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
    await server.signIn();
    const half = await view();
    expect(half.step).toBe("pools");
    expect(half.pools.map((pool) => [pool.name, pool.status])).toEqual([
      ["fast", "created"],
      [null, "waiting"],
    ]);

    await post("/pools", { pools: [{ partition: 2, name: "bulk" }] });
    await server.app.close();
    server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
    await server.signIn();
    expect(await view()).toMatchObject({ step: "add", createdPools: [{ name: "fast" }, { name: "bulk" }] });
  });

  it("reads a whole-disk pool back as the Whole disk row", async () => {
    plug();
    await wipe();
    await post("/partitions", { layout: "whole" });
    await post("/pools", { pools: [{ partition: "whole", name: "backup" }] });
    await server.app.close();
    server = await startTestServer({ helper, diskTimings: { presenceIntervalMs: 20, wakePollMs: 5 } });
    await server.signIn();

    expect(await view()).toMatchObject({ step: "add", pools: [{ partition: "whole", name: "backup", status: "created" }] });
  });

  it("asks to start again after a helper restart: back to Wipe before any pool, on to Add disk once pools exist", async () => {
    plug();
    await wipe();
    helper.restart();
    expect(await view()).toMatchObject({ step: "wipe", beingPrepared: false, startAgain: true });
    expect((await wipe()).json()).toMatchObject({ step: "partitions", startAgain: false });

    await post("/partitions", { layout: "whole" });
    await post("/pools", { pools: [{ partition: "whole", name: "backup" }] });
    helper.restart();
    const after = await view();
    expect(after).toMatchObject({ step: "add", beingPrepared: false, startAgain: true, createdPools: [] });
    // Its pools can't be destroyed until the Disk is added; Go on to Add disk adds them.
    const destroy = await post("/pools/destroy", { pool: "backup", confirmation: { id: crypto.randomUUID(), typed: "backup" } });
    expect(destroy.json<{ code: string }>().code).toBe("not-created-here");

    await post("/add", { label: "Backup C" });
    await vi.waitFor(async () => {
      expect((await view()).addition).toMatchObject({ status: "added" });
    });
  });

  it("says the disk is gone once the host no longer lists it", async () => {
    plug();
    await wipe();
    usb.removeDevice("2-1");

    expect(await view()).toMatchObject({ diskGone: true, disk: null, partitions: [], pools: [] });
  });
});

describe("confirmations for Prepare a disk", () => {
  it("issues a wipe's and a pool destroy's without a Pool of NotLost's", async () => {
    plug();
    await prepareTwoPools();
    const response = await server.request({
      method: "POST",
      url: "/api/confirmations",
      payload: { operation: "pool.destroy", target: "fast" },
    });
    expect(response.json()).toMatchObject({ phrase: "fast", preview: { operation: "pool.destroy", pool: "fast", disks: ["Extreme SSD"] } });

    plug("2-2", { blockDevices: ["sdc"], bound: true });
    const wipeOne = await server.request({ method: "POST", url: "/api/confirmations", payload: { operation: "disk.wipe", target: "2-2" } });
    expect(wipeOne.json()).toMatchObject({ preview: { operation: "disk.wipe", busId: "2-2", model: "Extreme SSD" } });
  });

  it("refuses a wipe of an added disk and a disk gone, and takes a destroy of one of NotLost's imported Pools", async () => {
    plug("2-3", { blockDevices: ["sdd"], bound: true });
    const guid = zfsHost.addPool({ name: "tank", imported: true, devices: ["sdd"] });
    seedDisk(server.app.database.db, { id: "d1", serial: "S-2-3", busId: "2-3", poolName: "tank", guid, poolId: "p1" });
    const issue = (payload: object) => server.request({ method: "POST", url: "/api/confirmations", payload });

    const added = await issue({ operation: "disk.wipe", target: "2-3" });
    expect([added.statusCode, added.json<{ code: string }>().code]).toEqual([409, "already-added"]);
    const gone = await issue({ operation: "disk.wipe", target: "9-9" });
    expect([gone.statusCode, gone.json<{ code: string }>().code]).toEqual([404, "not-found"]);
    expect(helper.callsTo("confirmation.issue")).toEqual([]);
    // Destroy pool on Pool › Settings (devices 0011).
    await vi.waitFor(async () => {
      const stored = await issue({ operation: "pool.destroy", target: "tank" });
      expect(stored.json()).toMatchObject({ preview: { operation: "pool.destroy", pool: "tank" } });
    });
  });
});
