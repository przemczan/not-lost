import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { helperOperations, type HelperOperationName } from "@notlost/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { request } from "./frame/testClient.ts";
import { controllableRun } from "./testing/controllableRun.ts";
import { relocateMountpoints } from "./testing/context.ts";
import { writeBlockTree } from "./testing/blockTree.ts";
import { startTestHelper, type TestHelper } from "./testing/startTestHelper.ts";

const SHARE_ID = "11111111-1111-4111-8111-111111111111";
const MOUNT_ID = "22222222-2222-4222-8222-222222222222";
const ADDRESS = "//nas/media";
const USERNAME = "alice";
const PASSWORD = "correct-horse-battery-staple-4711";

const directories: string[] = [];
const helpers: TestHelper[] = [];

afterEach(async () => {
  for (const helper of helpers.splice(0)) await helper.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

async function startHelperWithShare(): Promise<TestHelper> {
  const tmpDir = mkdtempSync(join(tmpdir(), "d-"));
  directories.push(tmpDir);
  const helper = await startTestHelper({ tmpDir });
  helpers.push(helper);
  helper.host.seedShare({ id: SHARE_ID, address: ADDRESS, username: USERNAME, password: PASSWORD });
  helper.fakes.smb.addShare({ unc: ADDRESS, username: USERNAME, password: PASSWORD });
  return helper;
}

describe("secrets through the daemon", () => {
  it("never puts the password in a log line, a reply or the stored share", async () => {
    const helper = await startHelperWithShare();
    const replies = [
      await request(helper.socketPath, "secrets.encrypt", {
        shareId: SHARE_ID,
        address: ADDRESS,
        username: USERNAME,
        plaintext: PASSWORD,
      }),
      await request(helper.socketPath, "smb.mount", { shareId: SHARE_ID, mountId: MOUNT_ID }),
      await request(helper.socketPath, "smb.isMounted", { mountId: MOUNT_ID }),
      await request(helper.socketPath, "smb.unmount", { mountId: MOUNT_ID }),
    ];
    expect(replies[1]?.[0]).toMatchObject({ type: "result" });
    expect(replies[3]?.[0]).toMatchObject({ type: "result" });

    expect(JSON.stringify(replies)).not.toContain(PASSWORD);
    expect(JSON.stringify(helper.host.logger.lines)).not.toContain(PASSWORD);
    const stored = helper.host.context.readShare(SHARE_ID);
    expect(JSON.stringify(stored)).not.toContain(PASSWORD);
    expect(JSON.stringify([...helper.fakes.smb.mountTable()])).not.toContain(PASSWORD);
  });
});

describe("shutdown through the daemon", () => {
  it("cancels a running rsync when the helper closes", async () => {
    const helper = await startHelperWithShare();
    const poolRoot = join(helper.host.mountRoot, "..", "pools");
    mkdirSync(join(poolRoot, "tank", "data"), { recursive: true });
    relocateMountpoints(helper.fakes, poolRoot);
    const guid = helper.fakes.zfsHost.addPool({ name: "tank", imported: true, datasets: [{ name: "data" }] });
    helper.host.seedDisk({ poolName: "tank", poolGuid: guid });
    const control = controllableRun();
    helper.fakes.rsync.start = () => control.run;

    await request(helper.socketPath, "smb.mount", { shareId: SHARE_ID, mountId: MOUNT_ID });
    const socket = connect(helper.socketPath);
    const received: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => received.push(chunk));
    socket.on("error", () => undefined);
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    socket.write(
      `${JSON.stringify({
        operation: "rsync.start",
        arguments: {
          mountId: MOUNT_ID,
          sourceSubpath: "",
          pool: "tank",
          destinationPath: "data",
          mirror: false,
          excludes: [],
          dryRun: false,
        },
      })}\n`,
    );
    await vi.waitFor(() => expect(Buffer.concat(received).toString()).toContain('"type":"run"'));

    await helper.close();
    await closed;

    expect(control.cancelCalls()).toBe(1);
    expect(helper.host.context.runs.list().every((run) => run.state !== "running")).toBe(true);
  });
});

describe("disk identity fields through the daemon", () => {
  it("passes block devices, model, size and pool devices through usb.list and the pool listings", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "d-"));
    directories.push(tmpDir);
    const helper = await startTestHelper({ tmpDir });
    helpers.push(helper);
    helper.fakes.usb.addDevice({
      busId: "2-1",
      vendor: "0781",
      product: "5583",
      serial: "S1",
      bound: true,
      blockDevices: ["sdb"],
      model: "Elements",
      sizeBytes: 1024,
    });
    helper.fakes.usb.addDevice({ busId: "2-2", vendor: "0781", product: "5584" });
    helper.fakes.zfsHost.addPool({ name: "other", guid: "222", devices: ["sdc"] });
    helper.fakes.zfsHost.addPool({ name: "live", guid: "333", imported: true, devices: ["sdb", "sdd"] });

    const result = async (operation: string) => (await request(helper.socketPath, operation))[0]?.["result"];
    expect(await result("usb.list")).toMatchObject({
      devices: [
        { busId: "2-1", blockDevices: ["sdb"], model: "Elements", sizeBytes: 1024 },
        { busId: "2-2", blockDevices: [], model: null, sizeBytes: null },
      ],
    });
    expect(await result("pool.listImportable")).toMatchObject({ pools: [{ name: "other", devices: ["sdc"] }] });
    expect(await result("pool.listImported")).toMatchObject({ pools: [{ name: "live", devices: ["sdb", "sdd"] }] });
  });
});

describe("property refusals through the daemon", () => {
  it("names the refused property on the error line", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "d-"));
    directories.push(tmpDir);
    const helper = await startTestHelper({ tmpDir });
    helpers.push(helper);
    const guid = helper.fakes.zfsHost.addPool({ name: "tank", imported: true, datasets: [{ name: "vm", type: "zvol" }] });
    helper.host.seedDisk({ poolName: "tank", poolGuid: guid });

    const reply = await request(helper.socketPath, "dataset.setProperties", { dataset: "tank/vm", changes: { quotaBytes: 1024 } });
    expect(reply).toEqual([
      { type: "error", code: "NotAllowed", message: expect.any(String), reason: "property-not-applicable", property: "quotaBytes" },
    ]);
  });
});

describe("Prepare a disk through the daemon", () => {
  it("wipes, partitions, creates a pool and destroys it, journalling the confirmations without the typed text", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "d-"));
    directories.push(tmpDir);
    const poolsRoot = join(tmpDir, "root");
    mkdirSync(poolsRoot);
    const blockUsage = writeBlockTree(join(tmpDir, "tree"), { disks: [{ name: "sdx", majorMinor: "8:16" }] });
    const helper = await startTestHelper({ tmpDir, blockUsage, mountpointRoots: { pools: poolsRoot, others: [] } });
    helpers.push(helper);
    helper.fakes.usb.addDevice({
      busId: "2-4",
      vendor: "1058",
      product: "25A3",
      serial: "S1",
      bound: true,
      blockDevices: ["sdx"],
      model: "Elements",
    });
    helper.fakes.diskPreparation.addDisk({ name: "sdx", partitions: [{ sizeBytes: 1024 * 1024 * 1024, fileSystem: "ext4" }] });
    const raw = async (operation: HelperOperationName, args: Record<string, unknown>): Promise<unknown> => {
      const [line] = await request(helper.socketPath, operation, args);
      if (line?.["type"] !== "result") throw new Error(`${operation} answered ${JSON.stringify(line)}`);
      return line["result"];
    };
    const { result: issued } = helperOperations["confirmation.issue"];

    expect(await raw("disk.readLayout", { busId: "2-4" })).toMatchObject({ beingPrepared: false, createdPools: [] });
    const wipeIssued = issued.parse(await raw("confirmation.issue", { operation: "disk.wipe", target: "2-4" }));
    expect(wipeIssued.phrase).toBe("Elements");
    const wipeId = wipeIssued.confirmationId;
    expect(await raw("disk.wipe", { busId: "2-4", confirmation: { id: wipeId, typed: "Elements" } })).toMatchObject({ ok: true });
    expect(await raw("disk.writePartitionTable", { busId: "2-4", partitions: [{ sizeBytes: "rest" }] })).toMatchObject({
      partitions: [{ number: 1 }],
    });
    const created = helperOperations["pool.create"].result.parse(
      await raw("pool.create", { name: "media", device: { busId: "2-4", partition: 1 } }),
    );
    const { guid } = created.pool;
    expect(await raw("disk.readLayout", { busId: "2-4" })).toMatchObject({ beingPrepared: true, createdPools: [{ name: "media", guid }] });
    const destroyIssued = issued.parse(await raw("confirmation.issue", { operation: "pool.destroy", target: "media" }));
    const destroyId = destroyIssued.confirmationId;
    expect(await raw("pool.destroy", { pool: "media", confirmation: { id: destroyId, typed: "media" } })).toEqual({
      ok: true,
      message: null,
      guid,
    });
    expect(await raw("disk.readLayout", { busId: "2-4" })).toMatchObject({ createdPools: [] });

    const journalled = helper.host.logger.lines.filter((line) => line.message === "confirmed operation");
    expect(journalled.map((line) => line.fields)).toEqual([
      expect.objectContaining({ operation: "confirmation.issue:disk.wipe", identity: "1058:25A3:S1", confirmationId: wipeId }),
      { operation: "disk.wipe", target: "2-4", identity: "1058:25A3:S1", confirmationId: wipeId, outcome: "ok" },
      expect.objectContaining({ operation: "confirmation.issue:pool.destroy", identity: guid, confirmationId: destroyId }),
      { operation: "pool.destroy", target: "media", identity: guid, confirmationId: destroyId, outcome: "ok" },
    ]);
    for (const line of helper.host.logger.lines) expect(line.fields).not.toHaveProperty("typed");
  });
});
