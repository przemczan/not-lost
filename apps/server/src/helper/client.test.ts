import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { controllableRun, relocateMountpoints, startTestHelper, type TestHelper } from "@notlost/helper/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHelperClient, HelperError, HelperUnavailable, type HelperClient } from "./index.ts";

const MOUNT_ID = "8b3f2c7e-5d1a-4e6b-9c0d-1a2b3c4d5e6f";
const SHARE_ID = "5a1c3b0e-2d6a-4a53-9a43-5a8a1f0f7d11";

let tmpDir: string;
let poolRoot: string;
let helper: TestHelper;
let client: HelperClient;

async function readAll(stream: AsyncIterable<Buffer>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

beforeEach(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "nl-"));
  poolRoot = join(tmpDir, "pools");
  mkdirSync(join(poolRoot, "tank"), { recursive: true });
  helper = await startTestHelper({ tmpDir });
  relocateMountpoints(helper.fakes, poolRoot);
  const guid = helper.fakes.zfsHost.addPool({ name: "tank", imported: true, datasets: [] });
  helper.host.seedDisk({ poolName: "tank", poolGuid: guid });
  client = createHelperClient({ socketPath: helper.socketPath, callTimeoutMs: 5000 });
});

afterEach(async () => {
  await helper.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("call", () => {
  it("returns typed results", async () => {
    helper.fakes.usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1" });
    const status = await client.call("helper.status", {});
    expect(status).toMatchObject({ protocol: 2, keyPresent: true, runs: 0 });
    const { devices } = await client.call("usb.list", {});
    expect(devices[0]?.fingerprint).toBe("0781:5583:S1");
  });

  it("maps the helper's refusals to HelperError with their code", async () => {
    await expect(client.call("usb.bind", { busId: "9-9" })).rejects.toMatchObject({ name: "HelperError", code: "NotFound" });
    await expect(client.call("pool.export", { pool: "unknown" })).rejects.toBeInstanceOf(HelperError);
    await expect(client.call("zfs.listSnapshots", { pool: "-bad" })).rejects.toMatchObject({ code: "InvalidArguments" });
  });

  it("keeps the reason and the property of a refusal", async () => {
    await expect(client.call("dataset.setProperties", { dataset: "tank", changes: { mountpoint: null } })).rejects.toMatchObject({
      code: "NotAllowed",
      reason: "root-mountpoint",
      property: "mountpoint",
    });
  });

  it("encrypts a secret without decrypting it", async () => {
    const { ciphertext } = await client.call("secrets.encrypt", {
      shareId: SHARE_ID,
      address: "//nas/data",
      username: "u",
      plaintext: "pw",
    });
    expect(ciphertext).toMatch(/^v1\./);
  });

  it("gives HelperUnavailable when nothing listens", async () => {
    const lonely = createHelperClient({ socketPath: join(tmpDir, "none.sock") });
    await expect(lonely.call("helper.status", {})).rejects.toBeInstanceOf(HelperUnavailable);
  });

  it("stops when the signal aborts", async () => {
    const controller = new AbortController();
    controller.abort(new Error("stop"));
    await expect(client.call("helper.status", {}, { signal: controller.signal })).rejects.toThrow("stop");
  });
});

describe("files", () => {
  beforeEach(() => {
    writeFileSync(join(poolRoot, "tank", "a.txt"), "0123456789");
    mkdirSync(join(poolRoot, "tank", "dir"));
    symlinkSync("a.txt", join(poolRoot, "tank", "link"));
  });

  it("lists a directory in batches", async () => {
    const listing = client.listFiles({ dataset: "tank", view: "live", path: "" });
    const names: string[] = [];
    for await (const batch of listing) names.push(...batch.map((entry) => entry.name));
    expect(names.toSorted()).toEqual(["a.txt", "dir", "link"]);
    expect(listing.truncated).toBe(false);
  });

  it("streams a byte range and refuses a symlink", async () => {
    const file = await client.readFile({ dataset: "tank", view: "live", path: "a.txt", range: { start: 2, length: 4 } });
    expect(file).toMatchObject({ size: 10, range: { start: 2, length: 4 } });
    expect((await readAll(file.stream)).toString()).toBe("2345");
    await expect(client.readFile({ dataset: "tank", view: "live", path: "link" })).rejects.toMatchObject({ code: "NotAllowed" });
  });

  it("closes the file when the stream is destroyed", async () => {
    writeFileSync(join(poolRoot, "tank", "big.bin"), Buffer.alloc(8 * 1024 * 1024));
    const file = await client.readFile({ dataset: "tank", view: "live", path: "big.bin" });
    expect(await client.call("pool.export", { pool: "tank" }).catch((error: unknown) => error)).toMatchObject({ code: "Busy" });
    file.stream.destroy();
    await expect
      .poll(() =>
        client.call("pool.export", { pool: "tank" }).then(
          () => "exported",
          (error: unknown) => String(error),
        ),
      )
      .toBe("exported");
  });
});

describe("rsync", () => {
  it("starts a run, drops the connection, attaches again and cancels", async () => {
    const mountPoint = join(helper.host.mountRoot, MOUNT_ID);
    mkdirSync(join(mountPoint, "docs"), { recursive: true });
    helper.helper.context.smbMounts.set(MOUNT_ID, mountPoint);
    helper.fakes.smb.seedMount(mountPoint);
    const control = controllableRun();
    helper.fakes.rsync.start = () => control.run;

    const run = await client.startRsync({
      mountId: MOUNT_ID,
      sourceSubpath: "docs",
      pool: "tank",
      destinationPath: "backup",
      mirror: false,
      excludes: [],
      dryRun: false,
    });
    control.emit("one");
    const first = run.events[Symbol.asyncIterator]();
    expect((await first.next()).value).toMatchObject({ seq: 1 });
    run.detach();

    control.emit("two");
    const again = await client.attachRsync({ handle: run.handle, afterSeq: 1 });
    const seen = again.events[Symbol.asyncIterator]();
    expect((await seen.next()).value).toMatchObject({ seq: 2, event: { text: "two" } });

    await client.call("rsync.cancel", { handle: run.handle });
    await expect(again.result).resolves.toMatchObject({ cancelled: true });
    expect((await client.call("rsync.list", {})).runs[0]).toMatchObject({ state: "finished" });
  });
});
