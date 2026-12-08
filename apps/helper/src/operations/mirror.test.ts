import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperOperations } from "@notlost/contracts";
import { ZfsOperationFailed, type PoolMember, type UsbDisk } from "@notlost/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIRMATION_LIFETIME_MS } from "../confirmations.ts";
import { poolLockKey, usbLockKey } from "../locks.ts";
import { writeBlockTree } from "../testing/blockTree.ts";
import { createFakes, createTestHost, readOnlyRefusal, reopenReadOnly, type HelperFakes, type TestHost } from "../testing/context.ts";
import { refusalOf } from "../testing/datasetHost.ts";
import { confirmationHandlers } from "./confirmation.ts";
import { mirrorHandlers } from "./mirror.ts";

const call = { signal: new AbortController().signal };
const GIB = 1024 * 1024 * 1024;
/** The pool's first disk, stored with the pool; its leaf is `11`. */
const SIDE_A = { vendor: "1058", product: "Elements A", serial: "A1" };
/** A Mirror's other disk, stored with no pool of its own; its leaf is `12`. */
const SIDE_B = { vendor: "1058", product: "Elements B", serial: "B1" };
/** The disk being prepared, the new side. */
const NEW_BUS_ID = "3-1";
const NEW = { vendor: "0bc2", product: "Expansion", serial: "N1" };
const NEW_MODEL = "Seagate Expansion";
const GUID = "10";

let directory: string;
let fakes: HelperFakes;
let host: TestHost;
let now: number;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-mirror-"));
  now = Date.parse("2026-12-08T10:00:00.000Z");
  fakes = createFakes();
  fakes.usb.addDevice({ busId: "2-1", ...SIDE_A, model: "WD Elements A", bound: true, blockDevices: ["sdb"] });
  fakes.usb.addDevice({ busId: "2-2", ...SIDE_B, model: "", bound: true, blockDevices: ["sdc"] });
  fakes.usb.addDevice({ busId: NEW_BUS_ID, ...NEW, model: NEW_MODEL, bound: true, blockDevices: ["sdz"] });
  fakes.diskPreparation.addDisk({ name: "sdz", sizeBytes: 200 * GIB });
  host = hostWith();
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function hostWith(protectedPools: readonly string[] = []): TestHost {
  const hostDirectory = mkdtempSync(join(directory, "host-"));
  const blockUsage = writeBlockTree(join(hostDirectory, "tree"), {
    disks: [
      { name: "sdb", majorMinor: "8:16" },
      { name: "sdc", majorMinor: "8:32" },
      { name: "sdz", majorMinor: "8:48" },
    ],
  });
  return createTestHost({ tmpDir: hostDirectory, fakes, blockUsage, protectedPools, now: () => now });
}

const member = (vdevGuid: string, disk: string): PoolMember => ({
  vdevGuid,
  disk,
  partitionUuid: null,
  partitionNumber: null,
  wholeDisk: true,
});

/** A stored Single pool `tank` on side A. */
function single(): void {
  fakes.zfsHost.addPool({ name: "tank", guid: GUID, imported: true, members: [member("11", "sdb")] });
  host.seedDisk({ ...SIDE_A, poolName: "tank", poolGuid: GUID, vdevGuid: "11" });
}

/** A stored two-way Mirror `tank` on sides A and B; with `missingA`, side A's disk is gone. */
function mirror({ missingA = false } = {}): void {
  if (missingA) {
    fakes.usb.removeDevice("2-1");
    fakes.zfsHost.addPool({ name: "tank", guid: GUID, imported: true, members: [member("12", "sdc")], absentMembers: ["11"] });
  } else {
    fakes.zfsHost.addPool({ name: "tank", guid: GUID, imported: true, members: [member("11", "sdb"), member("12", "sdc")] });
  }
  host.seedDisk({ ...SIDE_A, poolName: "tank", poolGuid: GUID, vdevGuid: "11" });
  host.seedDisk(SIDE_B);
}

async function listed(busId: string): Promise<UsbDisk> {
  const device = (await fakes.usb.listDisks()).find((candidate) => candidate.busId === busId);
  if (device === undefined) throw new Error(`no ${busId}`);
  return device;
}

/** Makes the disk at `busId` (default the new one) being prepared, as a wipe would. */
async function prepared(busId = NEW_BUS_ID): Promise<void> {
  host.context.preparingDisks.markPrepared(await listed(busId));
}

const handlers = () => mirrorHandlers(host.context);
const attach = (memberGuid = "11", busId = NEW_BUS_ID, pool = "tank") =>
  handlers()["pool.attachMirrorDisk"]({ pool, member: memberGuid, device: { busId, partition: "whole" } }, call);
const replace = (confirmation?: { id: string; typed: string }, memberGuid = "11", busId = NEW_BUS_ID, pool = "tank") =>
  handlers()["pool.replaceMirrorDisk"](
    { pool, member: memberGuid, device: { busId, partition: "whole" }, ...(confirmation === undefined ? {} : { confirmation }) },
    call,
  );
const issue = (memberGuid = "11", busId = NEW_BUS_ID, target = "tank") =>
  confirmationHandlers(host.context)["confirmation.issue"](
    { operation: "pool.replaceMirrorDisk", target, member: memberGuid, busId },
    call,
  );

/** The leaves of `tank` as the host lists them now. */
async function leaves(): Promise<string[]> {
  const pool = (await fakes.fileSystem.listImportedPools()).find((candidate) => candidate.name === "tank");
  return (pool?.members ?? []).map((leaf) => `${leaf.vdevGuid}@${leaf.disk}`);
}

describe("pool.attachMirrorDisk", () => {
  it("attaches the whole disk being prepared to a Single pool's leaf, making it a Mirror", async () => {
    single();
    await prepared();
    const answer = await attach();
    expect(helperOperations["pool.attachMirrorDisk"].result.safeParse(answer).success).toBe(true);
    expect(await leaves()).toEqual(["11@sdb", `${answer.vdevGuid}@sdz`]);
    expect((await fakes.fileSystem.listImportedPools())[0]?.layout).toBe("mirror");
    // The labels ZFS wrote are the preparation's own, not data someone else wrote.
    const layout = await fakes.diskPreparation.readLayout("sdz");
    expect(layout.signatures.length).toBeGreaterThan(0);
    expect(host.context.preparingDisks.foreignSignatures(await listed(NEW_BUS_ID), layout)).toEqual([]);
    expect(host.logger.lines.at(-1)?.fields).toEqual({
      operation: "pool.attachMirrorDisk",
      pool: "tank",
      guid: GUID,
      member: "11",
      busId: NEW_BUS_ID,
      outcome: "ok",
    });
  });

  it("refuses a Mirror, which would become a three-way one", async () => {
    mirror();
    await prepared();
    expect(await refusalOf(attach())).toBe("NotAllowed/unsupported-layout");
    expect(await leaves()).toEqual(["11@sdb", "12@sdc"]);
  });

  it("refuses a member that isn't the pool's leaf (NotFound)", async () => {
    single();
    await prepared();
    expect(await refusalOf(attach("99"))).toBe("NotFound");
    expect(await leaves()).toEqual(["11@sdb"]);
  });

  it("refuses a disk that isn't being prepared", async () => {
    single();
    expect(await refusalOf(attach())).toBe("NotAllowed");
    expect(await leaves()).toEqual(["11@sdb"]);
  });

  it("refuses a disk being prepared with anything on it (target-in-use)", async () => {
    single();
    await prepared();
    // A table the preparation wrote itself.
    await fakes.diskPreparation.writePartitionTable("sdz", [{ sizeBytes: "rest", typeGuid: fakes.fileSystem.partitionType }]);
    host.context.preparingDisks.noteWritten(await listed(NEW_BUS_ID), await fakes.diskPreparation.readLayout("sdz"));
    expect(await refusalOf(attach())).toBe("NotAllowed/target-in-use");
    // A signature someone else wrote.
    fakes.diskPreparation.addDisk({ name: "sdz", sizeBytes: 200 * GIB, fileSystem: "ext4" });
    expect(await refusalOf(attach())).toBe("NotAllowed/target-in-use");
    expect(await leaves()).toEqual(["11@sdb"]);
  });

  it("refuses a system pool, a pool on an internal disk and a new disk holding a system pool (target-system)", async () => {
    single();
    await prepared();
    host = hostWith(["tank"]);
    await prepared();
    expect(await refusalOf(attach())).toBe("NotAllowed/target-system");

    host = hostWith(["rpool"]);
    host.seedDisk({ ...SIDE_A, poolName: "tank", poolGuid: GUID, vdevGuid: "11" });
    await prepared();
    fakes.zfsHost.addPool({ name: "rpool", imported: false, devices: ["sdz"] });
    expect(await refusalOf(attach())).toBe("NotAllowed/target-system");

    fakes.zfsHost.addPool({ name: "inside", guid: "20", imported: true, members: [member("21", "sda")] });
    host.context.guard.noteImported("20");
    expect(await refusalOf(attach("21", NEW_BUS_ID, "inside"))).toBe("NotAllowed/target-system");
    expect(await leaves()).toEqual(["11@sdb"]);
  });

  it("refuses a pool imported read-only (pool-read-only)", async () => {
    single();
    await prepared();
    await reopenReadOnly(fakes, "tank");
    await expect(attach()).rejects.toMatchObject(readOnlyRefusal("tank"));
    expect(await leaves()).toEqual(["11@sdb"]);
  });

  it("is Busy while the pool or the disk is locked", async () => {
    single();
    await prepared();
    await host.context.locks.run(poolLockKey(GUID), async () => {
      expect(await refusalOf(attach())).toBe("Busy");
    });
    await host.context.locks.run(usbLockKey(NEW_BUS_ID), async () => {
      expect(await refusalOf(attach())).toBe("Busy");
    });
    expect(await leaves()).toEqual(["11@sdb"]);
  });

  it("answers CommandFailed with the host's message when zpool attach fails", async () => {
    single();
    await prepared();
    fakes.fileSystem.failures.failNext("attachMirrorDevice", new ZfsOperationFailed("not-found", "cannot attach: no such device"));
    await expect(attach()).rejects.toMatchObject({ code: "CommandFailed", message: "cannot attach: no such device" });
    expect(host.logger.lines.at(-1)?.fields).toMatchObject({
      operation: "pool.attachMirrorDisk",
      outcome: "failed",
      code: "CommandFailed",
    });
  });
});

describe("pool.replaceMirrorDisk", () => {
  it("refuses a pool imported read-only (pool-read-only), issuing no confirmation", async () => {
    mirror({ missingA: true });
    await prepared();
    await reopenReadOnly(fakes, "tank");
    await expect(issue()).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(replace({ id: crypto.randomUUID(), typed: "tank" })).rejects.toMatchObject(readOnlyRefusal("tank"));
  });

  it("replaces a present side after its confirmation, the pool still a target mid-replace", async () => {
    mirror();
    await prepared();
    const issued = await issue();
    expect(issued.phrase).toBe("tank");
    expect(helperOperations["confirmation.issue"].result.safeParse(issued).success).toBe(true);
    expect(issued.preview).toEqual({
      operation: "pool.replaceMirrorDisk",
      pool: "tank",
      guid: GUID,
      leaving: { vdevGuid: "11", disk: "WD Elements A" },
      newDisk: { busId: NEW_BUS_ID, fingerprint: (await listed(NEW_BUS_ID)).fingerprint, model: NEW_MODEL, sizeBytes: 200 * GIB },
    });
    const answer = await replace({ id: issued.confirmationId, typed: " tank " });
    expect(helperOperations["pool.replaceMirrorDisk"].result.safeParse(answer).success).toBe(true);
    expect(answer).toEqual({ ok: true, message: null, vdevGuid: expect.any(String) });
    const status = await fakes.fileSystem.poolStatus("tank");
    expect(status.members.map((leaf) => [leaf.vdevGuid, leaf.replacing])).toEqual(
      expect.arrayContaining([
        ["11", "old"],
        [answer.vdevGuid, "new"],
      ]),
    );
    // Its new leaf sits on a disk being prepared, which counts as resolved.
    expect(await refusalOf(host.context.poolTargets.poolTarget("tank"))).toBe("none");
    fakes.zfsHost.finishResilver("tank");
    expect((await leaves()).toSorted()).toEqual(["12@sdc", `${answer.vdevGuid ?? ""}@sdz`].toSorted());
  });

  it("replaces a missing side, its leaving disk null in the preview", async () => {
    mirror({ missingA: true });
    await prepared();
    const issued = await issue();
    expect(issued.preview).toMatchObject({ leaving: { vdevGuid: "11", disk: null } });
    const answer = await replace({ id: issued.confirmationId, typed: "tank" });
    expect(answer).toMatchObject({ ok: true, message: null });
    expect(await refusalOf(host.context.poolTargets.poolTarget("tank"))).toBe("none");
    fakes.zfsHost.finishResilver("tank");
    expect(await leaves()).toEqual(["12@sdc", `${answer.vdevGuid ?? ""}@sdz`]);
  });

  it("refuses a Single pool, which has no side to replace", async () => {
    single();
    await prepared();
    expect(await refusalOf(issue())).toBe("NotAllowed/unsupported-layout");
    expect(await refusalOf(replace({ id: crypto.randomUUID(), typed: "tank" }))).toBe("NotAllowed/unsupported-layout");
  });

  it("refuses a member that is neither side (NotFound)", async () => {
    mirror();
    await prepared();
    expect(await refusalOf(issue("99"))).toBe("NotFound");
    expect(await refusalOf(replace({ id: crypto.randomUUID(), typed: "tank" }, "99"))).toBe("NotFound");
  });

  it("refuses a disk that isn't being prepared", async () => {
    mirror();
    expect(await refusalOf(issue())).toBe("NotAllowed");
    expect(await refusalOf(replace({ id: crypto.randomUUID(), typed: "tank" }))).toBe("NotAllowed");
  });

  it("refuses a disk being prepared with a signature (target-in-use)", async () => {
    mirror();
    await prepared();
    fakes.diskPreparation.addDisk({ name: "sdz", sizeBytes: 200 * GIB, fileSystem: "zfs_member" });
    expect(await refusalOf(issue())).toBe("NotAllowed/target-in-use");
    expect(await refusalOf(replace({ id: crypto.randomUUID(), typed: "tank" }))).toBe("NotAllowed/target-in-use");
  });

  it("refuses a system pool and a pool that gained a side on an internal disk (target-system)", async () => {
    mirror();
    host = hostWith(["tank"]);
    await prepared();
    expect(await refusalOf(issue())).toBe("NotAllowed/target-system");
    expect(await refusalOf(replace({ id: crypto.randomUUID(), typed: "tank" }))).toBe("NotAllowed/target-system");
    host = hostWith();
    host.seedDisk({ ...SIDE_A, poolName: "tank", poolGuid: GUID, vdevGuid: "11" });
    host.seedDisk(SIDE_B);
    await prepared();
    fakes.zfsHost.setPoolMembers("tank", [member("11", "sdb"), member("12", "sda")]);
    expect(await refusalOf(replace({ id: crypto.randomUUID(), typed: "tank" }))).toBe("NotAllowed/target-system");
  });

  it("refuses a missing, wrong, expired or stale confirmation before the command", async () => {
    mirror();
    await prepared();
    expect(await refusalOf(replace())).toBe("NotAllowed/confirmation-required");
    expect(await refusalOf(replace({ id: crypto.randomUUID(), typed: "tank" }))).toBe("NotAllowed/confirmation-required");

    let issued = await issue();
    expect(await refusalOf(replace({ id: issued.confirmationId, typed: "Tank" }))).toBe("NotAllowed/confirmation-mismatch");

    issued = await issue();
    now += CONFIRMATION_LIFETIME_MS;
    expect(await refusalOf(replace({ id: issued.confirmationId, typed: "tank" }))).toBe("NotAllowed/confirmation-expired");

    // Another disk being prepared in the same port.
    issued = await issue();
    fakes.usb.addDevice({ busId: NEW_BUS_ID, ...NEW, serial: "N2", model: NEW_MODEL, bound: true, blockDevices: ["sdz"] });
    await prepared();
    expect(await refusalOf(replace({ id: issued.confirmationId, typed: "tank" }))).toBe("NotAllowed/confirmation-stale");

    // The other side named.
    issued = await issue("12");
    expect(await refusalOf(replace({ id: issued.confirmationId, typed: "tank" }, "11"))).toBe("NotAllowed/confirmation-stale");

    // The leaving side's disk gone since.
    issued = await issue();
    fakes.zfsHost.setPoolMembers("tank", [member("12", "sdc")], ["11"]);
    expect(await refusalOf(replace({ id: issued.confirmationId, typed: "tank" }))).toBe("NotAllowed/confirmation-stale");
    expect((await fakes.fileSystem.poolStatus("tank")).members.every((leaf) => leaf.replacing === null)).toBe(true);
  });

  it("is Busy, before the confirmation is used, while the pool or the disk is locked", async () => {
    mirror();
    await prepared();
    const issued = await issue();
    await host.context.locks.run(poolLockKey(GUID), async () => {
      expect(await refusalOf(replace({ id: issued.confirmationId, typed: "tank" }))).toBe("Busy");
    });
    await host.context.locks.run(usbLockKey(NEW_BUS_ID), async () => {
      expect(await refusalOf(replace({ id: issued.confirmationId, typed: "tank" }))).toBe("Busy");
    });
    expect(await refusalOf(replace({ id: issued.confirmationId, typed: "tank" }))).toBe("none");
  });

  it("answers ok: false with the host's message when zpool replace fails", async () => {
    mirror();
    await prepared();
    const issued = await issue();
    fakes.fileSystem.failures.failNext("replaceMirrorDevice", new ZfsOperationFailed("unknown", "cannot replace 11: device is too small"));
    expect(await replace({ id: issued.confirmationId, typed: "tank" })).toEqual({
      ok: false,
      message: "cannot replace 11: device is too small",
      vdevGuid: null,
    });
    expect(host.logger.lines.at(-1)?.fields).toMatchObject({ operation: "pool.replaceMirrorDisk", outcome: "failed" });
    expect(await leaves()).toEqual(["11@sdb", "12@sdc"]);
  });

  it("journals the confirmation id and the pool, its GUID, the member and the bus id, never the typed text", async () => {
    mirror();
    await prepared();
    expect(await refusalOf(replace({ id: crypto.randomUUID(), typed: "typed-secret" }))).toBe("NotAllowed/confirmation-required");
    expect(host.logger.lines.at(-1)?.fields).toMatchObject({
      operation: "pool.replaceMirrorDisk",
      outcome: "refused",
      reason: "confirmation-required",
    });
    const issued = await issue();
    expect(host.logger.lines.at(-1)?.fields).toEqual({
      operation: "confirmation.issue:pool.replaceMirrorDisk",
      target: "tank",
      identity: GUID,
      member: "11",
      busId: NEW_BUS_ID,
      confirmationId: issued.confirmationId,
      outcome: "ok",
    });
    await replace({ id: issued.confirmationId, typed: "tank" });
    expect(host.logger.lines.at(-1)?.fields).toEqual({
      operation: "pool.replaceMirrorDisk",
      target: "tank",
      identity: GUID,
      member: "11",
      busId: NEW_BUS_ID,
      confirmationId: issued.confirmationId,
      outcome: "ok",
    });
    expect(JSON.stringify(host.logger.lines)).not.toContain("typed-secret");
  });
});
