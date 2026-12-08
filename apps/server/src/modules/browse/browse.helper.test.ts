import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { downloadFileUrl, fileListingPageSchema, type FileListingPage } from "@notlost/contracts";
import { relocateMountpoints, startTestHelper, type TestHelper } from "@notlost/helper/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHelperClient } from "../../helper/index.ts";
import { HOST, startTestServer, type TestServer } from "../../test-support.ts";
import { seedDisk } from "../disks/test-kit.ts";

const SNAPSHOT = "notlost-manual-20260101T000000Z";
const AUTOSNAP = "autosnap_2026-01-01_00:00:00_daily";

let tmpDir: string;
let root: string;
let helper: TestHelper;
let server: TestServer;

beforeEach(async () => {
  tmpDir = mkdtempSync(join(tmpdir(), "nl-"));
  const poolRoot = join(tmpDir, "pools");
  root = join(poolRoot, "tank");
  mkdirSync(join(root, "data"), { recursive: true });
  helper = await startTestHelper({ tmpDir });
  relocateMountpoints(helper.fakes, poolRoot);
  helper.fakes.usb.addDevice({ busId: "2-1", vendor: "0781", product: "5583", serial: "S1", bound: true, blockDevices: ["sdb"] });
  const guid = helper.fakes.zfsHost.addPool({ name: "tank", imported: true, devices: ["sdb"], datasets: [{ name: "data" }] });
  server = await startTestServer({
    databasePath: helper.host.databasePath,
    helper: createHelperClient({ socketPath: helper.socketPath, callTimeoutMs: 5000 }),
    diskTimings: { presenceIntervalMs: 25, wakePollMs: 10 },
  });
  seedDisk(server.app.database.db, { id: "d1", label: "Photos", serial: "S1", busId: "2-1", poolName: "tank", guid, poolId: "p1" });
  await untilAwake();
});

afterEach(async () => {
  await server.app.close();
  await helper.close();
  chmodSync(tmpDir, 0o700);
  rmSync(tmpDir, { recursive: true, force: true });
});

async function untilAwake(): Promise<void> {
  await vi.waitFor(() => {
    if (server.app.services.disks.state("d1").power !== "awake") throw new Error("The disk is not awake yet.");
  });
}

/** Whether this host can make a FIFO; the tests that need one are skipped without it, as the helper's are. */
const canMakeFifo = ((): boolean => {
  const probe = mkdtempSync(join(tmpdir(), "nl-fifo-"));
  try {
    execFileSync("mkfifo", [join(probe, "fifo")]);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

const poolInUse = (): boolean => helper.helper.context.poolUse.isUsed("tank");

/** Resolves when the response closes: true when all of it arrived. */
const ended = (response: IncomingMessage): Promise<boolean> =>
  new Promise((resolve) => {
    response.once("error", () => undefined);
    response.once("close", () => {
      resolve(response.complete);
    });
    response.resume();
  });

const filesUrl = (query: Record<string, string>): string => `/api/pools/p1/files?${new URLSearchParams(query).toString()}`;
const downloadUrl = (path: string, snapshot?: string, dataset?: string): string => downloadFileUrl("p1", { dataset, snapshot, path });

async function list(query: Record<string, string> = {}): Promise<FileListingPage> {
  const response = await server.request({ method: "GET", url: filesUrl(query) });
  expect(response.statusCode, response.body).toBe(200);
  return fileListingPageSchema.parse(response.json());
}

const errorOf = async (url: string, method: "GET" | "HEAD" | "DELETE" = "GET") => {
  const response = await server.request({ method, url });
  return { status: response.statusCode, ...response.json<{ code: string; message: string }>() };
};

describe("the browse routes", () => {
  it("need a session; ending a session needs the same origin, a listing doesn't", async () => {
    expect((await server.request({ method: "GET", url: filesUrl({}) })).statusCode).toBe(401);
    expect((await server.request({ method: "GET", url: downloadUrl("a") })).statusCode).toBe(401);
    expect((await server.request({ method: "DELETE", url: "/api/pools/p1/browse-session" })).statusCode).toBe(401);
    await server.signIn();

    const withoutMarker = await server.request({ method: "GET", url: filesUrl({}), headers: { "x-notlost-request": "" } });
    expect(withoutMarker.statusCode).toBe(200);
    const crossSite = await server.request({
      method: "DELETE",
      url: "/api/pools/p1/browse-session",
      headers: { origin: "http://evil.test" },
    });
    expect(crossSite.statusCode).toBe(403);
    expect((await server.request({ method: "DELETE", url: "/api/pools/p1/browse-session" })).statusCode).toBe(204);
    expect((await server.request({ method: "DELETE", url: "/api/pools/p1/browse-session" })).statusCode).toBe(204);
    expect(await errorOf("/api/pools/nope/browse-session", "DELETE")).toMatchObject({ status: 404, code: "not-found" });
  });

  describe("signed in", () => {
    beforeEach(async () => {
      await server.signIn();
    });

    it("refuses a path with .., NUL, an empty part or a leading slash, and other bad parameters", async () => {
      for (const path of ["..", "a/../b", "a\0b", "/etc", "a//b", "./a"]) {
        expect([path, await errorOf(filesUrl({ path }))]).toEqual([path, expect.objectContaining({ status: 400, code: "invalid-path" })]);
        expect(await errorOf(downloadUrl(path))).toMatchObject({ status: 400, code: "invalid-path" });
      }
      expect(await errorOf(filesUrl({ page: "0" }))).toMatchObject({ status: 400, code: "invalid-request" });
      expect(await errorOf(filesUrl({ snapshot: "-bad" }))).toMatchObject({ status: 400, code: "invalid-request" });
      expect(await errorOf(filesUrl({ other: "1" }))).toMatchObject({ status: 400, code: "invalid-request" });
      expect(await errorOf("/api/pools/nope/files")).toMatchObject({ status: 404, code: "not-found" });
      // The routes are the Pool's: a Disk's id names no Pool, and the old Disk routes are gone.
      expect(await errorOf("/api/pools/d1/files")).toMatchObject({ status: 404, code: "not-found" });
      expect((await server.request({ method: "GET", url: "/api/disks/d1/files" })).statusCode).toBe(404);
    });

    it("lists a folder sorted, with links, special files, odd names, child datasets and unreadable entries", async () => {
      writeFileSync(join(root, "file10.txt"), "ten");
      writeFileSync(join(root, "file2.txt"), "two");
      mkdirSync(join(root, "Folder"));
      symlinkSync("/etc/passwd", join(root, "link"));
      writeFileSync(Buffer.concat([Buffer.from(`${root}/`), Buffer.from([0x62, 0xff, 0x61])]), "x");
      const fifo = canMakeFifo;
      if (fifo) execFileSync("mkfifo", [join(root, "pipe")]);

      const page = await list();

      const shown = page.entries.map(({ displayName, type, downloadable, reason }) => [displayName, type, downloadable, reason]);
      expect(shown).toEqual([
        ["data", "dataset", false, "not-a-file"],
        ["Folder", "directory", false, "not-a-file"],
        ["b\\xffa", "file", false, "not-utf8"],
        ["file2.txt", "file", true, undefined],
        ["file10.txt", "file", true, undefined],
        ["link", "symlink", false, "symlink"],
        ...(fifo ? [["pipe", "special", false, "special"]] : []),
      ]);
      expect(page.entries.find((entry) => entry.name === "link")?.linkTarget).toBe("/etc/passwd");
      expect(page.entries.find((entry) => entry.name === "file2.txt")).toMatchObject({ sizeBytes: 3, modifiedAt: expect.any(String) });
      expect(page).toMatchObject({
        scope: { dataset: null },
        view: {},
        path: "",
        page: 1,
        pageCount: 1,
        total: shown.length,
        truncated: false,
        notInSnapshot: false,
      });

      writeFileSync(join(root, "aaa.txt"), "");
      expect((await list()).entries.map((entry) => entry.name)).toContain("aaa.txt");
    });

    it.skipIf(process.getuid?.() === 0)("marks the entries of a folder that can't be searched", async () => {
      mkdirSync(join(root, "closed"));
      writeFileSync(join(root, "closed", "x"), "");
      chmodSync(join(root, "closed"), 0o444);
      try {
        const page = await list({ path: "closed" });
        expect(page.entries).toMatchObject([{ name: "x", error: { code: "EACCES" }, downloadable: false, reason: "unreadable" }]);
      } finally {
        chmodSync(join(root, "closed"), 0o700);
      }
    });

    it("answers a missing folder, a file, a symlink and the files of a child dataset", async () => {
      writeFileSync(join(root, "f"), "");
      writeFileSync(join(root, "data", "inside.txt"), "in data");
      symlinkSync(join(root, "data"), join(root, "link"));
      expect(await errorOf(filesUrl({ path: "missing" }))).toMatchObject({ status: 404, code: "not-found" });
      expect(await errorOf(filesUrl({ path: "f" }))).toMatchObject({ status: 409, code: "not-a-directory" });
      expect(await errorOf(filesUrl({ path: "link" }))).toMatchObject({ status: 409, code: "not-a-directory" });
      expect((await list({ path: "data" })).entries.map((entry) => entry.name)).toEqual(["inside.txt"]);
    });

    it("shows a snapshot, a dataset without it, an unknown snapshot and a disabled snapshot directory", async () => {
      helper.fakes.zfsHost.addSnapshot({ dataset: "tank", name: SNAPSHOT });
      mkdirSync(join(root, ".zfs", "snapshot", SNAPSHOT, "data"), { recursive: true });
      writeFileSync(join(root, ".zfs", "snapshot", SNAPSHOT, "old.txt"), "old");
      writeFileSync(join(root, "new.txt"), "new");

      const page = await list({ snapshot: SNAPSHOT });
      expect(page.view).toEqual({ snapshot: SNAPSHOT });
      expect(page.entries.map((entry) => [entry.name, entry.type])).toEqual([
        ["data", "dataset"],
        ["old.txt", "file"],
      ]);
      expect(await list({ snapshot: SNAPSHOT, path: "data" })).toMatchObject({
        entries: [],
        notInSnapshot: true,
        inSnapshotBelow: [],
        pageCount: 1,
      });
      expect(server.app.services.browse.viewedSnapshots("p1")).toEqual(new Set([`tank@${SNAPSHOT}`]));
      const downloaded = await server.request({ method: "GET", url: downloadUrl("old.txt", SNAPSHOT) });
      expect([downloaded.statusCode, downloaded.body]).toEqual([200, "old"]);

      expect(await errorOf(filesUrl({ snapshot: "notlost-nope" }))).toMatchObject({ status: 404, code: "snapshot-not-found" });
      helper.fakes.zfsHost.addSnapshot({ dataset: "tank", name: "notlost-hidden" });
      const disabled = await errorOf(filesUrl({ snapshot: "notlost-hidden" }));
      expect(disabled).toMatchObject({ status: 502, code: "host-error", message: expect.stringContaining("snapdir") });
    });

    it("browses a child dataset live and in its own Other snapshot, and downloads from it", async () => {
      helper.fakes.zfsHost.addDataset("tank", { name: "data/vm" });
      mkdirSync(join(root, "data", "vm"));
      writeFileSync(join(root, "data", "live.txt"), "live");

      const livePage = await list({ dataset: "tank/data" });
      expect(livePage).toMatchObject({ scope: { dataset: "tank/data" }, view: {}, path: "" });
      expect(livePage.entries.map((entry) => [entry.name, entry.type])).toEqual([
        ["vm", "dataset"],
        ["live.txt", "file"],
      ]);

      helper.fakes.zfsHost.addSnapshot({ dataset: "tank/data", name: AUTOSNAP });
      const snapshotRoot = join(root, "data", ".zfs", "snapshot", AUTOSNAP);
      mkdirSync(join(snapshotRoot, "vm"), { recursive: true });
      writeFileSync(join(snapshotRoot, "old.txt"), "old");

      const snapshotPage = await list({ dataset: "tank/data", snapshot: AUTOSNAP });
      expect(snapshotPage).toMatchObject({ scope: { dataset: "tank/data" }, view: { snapshot: AUTOSNAP }, notInSnapshot: false });
      expect(snapshotPage.entries.map((entry) => [entry.name, entry.type])).toEqual([
        ["vm", "dataset"],
        ["old.txt", "file"],
      ]);
      expect(await list({ dataset: "tank/data", snapshot: AUTOSNAP, path: "vm" })).toMatchObject({
        notInSnapshot: true,
        inSnapshotBelow: [],
      });
      const downloaded = await server.request({ method: "GET", url: downloadUrl("old.txt", AUTOSNAP, "tank/data") });
      expect([downloaded.statusCode, downloaded.body]).toEqual([200, "old"]);
      expect(server.app.services.browse.viewedSnapshots("p1")).toEqual(new Set([`tank/data@${AUTOSNAP}`]));
    });

    it("leads from a whole-disk root without the snapshot to the child datasets that hold it", async () => {
      helper.fakes.zfsHost.addDataset("tank", { name: "data/vm" });
      for (const dataset of ["tank/data", "tank/data/vm"]) helper.fakes.zfsHost.addSnapshot({ dataset, name: AUTOSNAP });
      mkdirSync(join(root, "data", "vm", ".zfs", "snapshot", AUTOSNAP), { recursive: true });
      writeFileSync(join(root, "data", "vm", ".zfs", "snapshot", AUTOSNAP, "disk.img"), "img");

      const top = await list({ snapshot: AUTOSNAP });
      expect(top).toMatchObject({ scope: { dataset: null }, entries: [], notInSnapshot: true });
      expect(top.inSnapshotBelow).toEqual([
        { dataset: "tank/data", path: "data" },
        { dataset: "tank/data/vm", path: "data/vm" },
      ]);
      expect(server.app.services.browse.viewedSnapshots("p1")).toEqual(new Set());

      expect((await list({ snapshot: AUTOSNAP, path: "data/vm" })).entries.map((entry) => entry.name)).toEqual(["disk.img"]);
      expect(server.app.services.browse.viewedSnapshots("p1")).toEqual(new Set([`tank/data/vm@${AUTOSNAP}`]));
    });

    it("refuses an unknown dataset, a volume, and a snapshot no dataset in the scope has", async () => {
      helper.fakes.zfsHost.addDataset("tank", { name: "vol", type: "zvol" });
      helper.fakes.zfsHost.addSnapshot({ dataset: "tank", name: SNAPSHOT });
      expect(await errorOf(filesUrl({ dataset: "tank/nope" }))).toMatchObject({ status: 404, code: "dataset-not-found" });
      expect(await errorOf(downloadUrl("f", undefined, "tank/nope"))).toMatchObject({ status: 404, code: "dataset-not-found" });
      expect(await errorOf(filesUrl({ dataset: "tank/vol" }))).toMatchObject({ status: 409, code: "not-browsable" });
      expect(await errorOf(filesUrl({ dataset: "tank/data", snapshot: SNAPSHOT }))).toMatchObject({
        status: 404,
        code: "snapshot-not-found",
      });
      expect(await errorOf(downloadUrl("f", SNAPSHOT, "tank/data"))).toMatchObject({ status: 404, code: "snapshot-not-found" });
      expect(await errorOf(filesUrl({ dataset: "bad name" }))).toMatchObject({ status: 400, code: "invalid-request" });
    });

    it("downloads a file whole, by range, by suffix, and ignores several ranges or a stale If-Range", async () => {
      const content = Buffer.from("0123456789".repeat(100));
      writeFileSync(join(root, "data", "digits.bin"), content);
      const get = (headers: Record<string, string> = {}) => server.request({ method: "GET", url: downloadUrl("data/digits.bin"), headers });

      const whole = await get();
      expect(whole.statusCode).toBe(200);
      expect(whole.rawPayload.equals(content)).toBe(true);
      expect(whole.headers).toMatchObject({
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="digits.bin"; filename*=UTF-8''digits.bin`,
        "x-content-type-options": "nosniff",
        "content-security-policy": "sandbox; default-src 'none'",
        "cache-control": "no-store",
        "accept-ranges": "bytes",
        "content-length": "1000",
        etag: expect.stringMatching(/^W\/"3e8-[0-9a-f]+"$/),
        "last-modified": expect.stringMatching(/GMT$/),
      });
      const etag = String(whole.headers.etag);

      const partial = await get({ range: "bytes=10-19", "if-range": etag });
      expect([partial.statusCode, partial.body, partial.headers["content-range"], partial.headers["content-length"]]).toEqual([
        206,
        "0123456789",
        "bytes 10-19/1000",
        "10",
      ]);
      const suffix = await get({ range: "bytes=-5" });
      expect([suffix.statusCode, suffix.body, suffix.headers["content-range"]]).toEqual([206, "56789", "bytes 995-999/1000"]);
      const several = await get({ range: "bytes=0-1,5-6" });
      expect([several.statusCode, several.rawPayload.length]).toEqual([200, 1000]);
      const stale = await get({ range: "bytes=0-1", "if-range": 'W/"1-1"' });
      expect([stale.statusCode, stale.rawPayload.length]).toEqual([200, 1000]);
      const past = await get({ range: "bytes=5000-" });
      expect([past.statusCode, past.headers["content-range"]]).toEqual([416, "bytes */1000"]);
      const malformed = await get({ range: "lines=1-2" });
      expect(malformed.statusCode).toBe(200);

      const head = await server.request({ method: "HEAD", url: downloadUrl("data/digits.bin") });
      expect([head.statusCode, head.headers["content-length"], head.body]).toEqual([200, "1000", ""]);
    });

    it("sends an empty file and names an odd file name safely", async () => {
      const name = 'we"ird;\r\nnamé\\.txt';
      writeFileSync(join(root, name), "");
      const response = await server.request({ method: "GET", url: downloadUrl(name) });
      expect([response.statusCode, response.body, response.headers["content-length"]]).toEqual([200, "", "0"]);
      expect(response.headers["content-disposition"]).toBe(
        `attachment; filename="we_ird___nam__.txt"; filename*=UTF-8''we%22ird%3B%0D%0Anam%C3%A9%5C.txt`,
      );
    });

    it("refuses to download a folder, a symlink, a special file, or a name that isn't UTF-8", async () => {
      writeFileSync(join(root, "real"), "x");
      symlinkSync("real", join(root, "link"));
      writeFileSync(Buffer.concat([Buffer.from(`${root}/`), Buffer.from([0x62, 0xff, 0x61])]), "x");
      expect(await errorOf(downloadUrl("link"))).toMatchObject({
        status: 409,
        code: "not-downloadable",
        message: expect.stringContaining("link"),
      });
      expect(await errorOf(downloadUrl("data"))).toMatchObject({ status: 409, code: "not-downloadable" });
      expect(await errorOf(downloadUrl(""))).toMatchObject({ status: 409, code: "not-downloadable" });
      expect(await errorOf(downloadUrl("link/x"))).toMatchObject({ status: 409, code: "not-downloadable" });
      // The lossy name of a non-UTF-8 file names no file.
      expect(await errorOf(downloadUrl("b�a"))).toMatchObject({ status: 404, code: "not-found" });
      expect(await errorOf(downloadUrl("missing"))).toMatchObject({ status: 404, code: "not-found" });
    });

    it.skipIf(!canMakeFifo)("refuses to download a FIFO without opening it", async () => {
      execFileSync("mkfifo", [join(root, "pipe")]);
      expect(await errorOf(downloadUrl("pipe"))).toMatchObject({
        status: 409,
        code: "not-downloadable",
        message: expect.stringContaining("special"),
      });
    });

    describe("over a real connection", () => {
      let port: number;

      beforeEach(async () => {
        await server.app.listen({ port: 0, host: "127.0.0.1" });
        const address = server.app.server.address();
        if (address === null || typeof address === "string") throw new Error("The server listens on no port.");
        port = address.port;
        writeFileSync(join(root, "big.bin"), Buffer.alloc(64 * 1024 * 1024, 1));
      });

      /** Starts a download and resolves at its first bytes. */
      function startDownload(): Promise<{ response: IncomingMessage; stop: () => void }> {
        return new Promise((resolve, reject) => {
          const request = httpRequest(
            { host: "127.0.0.1", port, path: downloadUrl("big.bin"), headers: { host: HOST, cookie: server.cookie() ?? "" } },
            (response) => {
              response.once("data", () => {
                response.pause();
                resolve({ response, stop: () => request.destroy() });
              });
            },
          );
          request.once("error", reject);
          request.end();
        });
      }

      it("closes the file on the helper when the client goes away", async () => {
        const download = await startDownload();
        expect(download.response.statusCode).toBe(200);
        expect(poolInUse()).toBe(true);

        download.stop();

        await vi.waitFor(() => {
          expect(poolInUse()).toBe(false);
        });
      });

      it("aborts an open download when the disk is put to sleep with browsing ended, and the export goes ahead", async () => {
        const { response } = await startDownload();
        const complete = ended(response);
        const { disks } = server.app.services;
        await expect(disks.sleep("d1")).rejects.toMatchObject({ code: "browse-open" });

        await disks.sleep("d1", { endBrowsing: true });

        expect(await complete).toBe(false);
        expect(poolInUse()).toBe(false);
        expect(disks.state("d1").power).toBe("asleep");
        expect(await errorOf(filesUrl({}))).toMatchObject({ status: 409, code: "asleep" });
      });

      it("aborts an open download when the user ends browsing", async () => {
        const { response } = await startDownload();
        const complete = ended(response);

        expect((await server.request({ method: "DELETE", url: "/api/pools/p1/browse-session" })).statusCode).toBe(204);

        expect(await complete).toBe(false);
        await vi.waitFor(() => {
          expect(poolInUse()).toBe(false);
        });
        expect(await helper.fakes.fileSystem.listImportedPools()).toHaveLength(1);
        await expect(createHelperClient({ socketPath: helper.socketPath }).call("pool.export", { pool: "tank" })).resolves.toEqual({});
      });
    });
  });
});
