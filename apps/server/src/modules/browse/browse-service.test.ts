import type { Readable } from "node:stream";
import { BROWSE_PAGE_SIZE, type FileEntry } from "@notlost/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import type { KnownDisk } from "../disks/test-kit.ts";
import { fileEntry, BrowseHarness } from "./test-kit.ts";
import { BrowseError, type OpenRead } from "./types.ts";

const NOW = "2026-03-10T12:00:00.000Z";
const MINUTE = 60_000;
const SNAPSHOT = "notlost-auto-20260301T000000Z";

let b: BrowseHarness;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  b = new BrowseHarness();
});

afterEach(() => {
  b.close();
  vi.useRealTimers();
});

const tick = async (milliseconds: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(milliseconds);
};

const live = (path = "", page = 1) => ({ path, page });
const inSnapshot = (path = "", page = 1) => ({ snapshot: SNAPSHOT, path, page });

async function failure(promise: Promise<unknown>): Promise<BrowseError> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof BrowseError)) throw new Error(`Expected a BrowseError, got ${String(error)}`);
  return error;
}

const browseLeases = (disk: KnownDisk) => b.s.h.disks.state(disk.id).leases.filter((lease) => lease.kind === "browse");

const names = (entries: readonly { name: string }[]): string[] => entries.map((entry) => entry.name);

async function openRead(disk: KnownDisk, size = 1000, signal = new AbortController().signal): Promise<OpenRead> {
  b.stats.set("big.bin", fileEntry("big.bin", { size }));
  return b.browse.readFile(disk.poolId, { path: "big.bin" }, { start: 0, length: size }, signal);
}

/** Resolves with the error the stream is destroyed with (null for a plain destroy). */
function destroyed(stream: Readable): Promise<unknown> {
  return new Promise((resolve) => {
    let error: unknown = null;
    stream.once("error", (thrown: unknown) => {
      error = thrown;
    });
    stream.once("close", () => {
      resolve(error);
    });
  });
}

describe("the browse session", () => {
  it("takes one lease for the disk and touches it on every request", async () => {
    const disk = await b.awakeDisk();
    b.folder("", { entries: [fileEntry("a")] });
    const touch = vi.spyOn(b.s.h.disks.leases, "touch");

    await b.browse.listFiles(disk.poolId, live());
    const [lease] = browseLeases(disk);
    expect(lease?.expiresAt).toBe("2026-03-10T12:10:00.000Z");
    await tick(5 * MINUTE);
    await b.browse.listFiles(disk.poolId, live());

    expect(browseLeases(disk)).toEqual([{ ...lease, expiresAt: "2026-03-10T12:15:00.000Z" }]);
    expect(touch).toHaveBeenCalledTimes(2);
    expect(touch).toHaveBeenCalledWith(lease?.id);
  });

  it("is one per Pool, named by the Pool's id, and ends on its own", async () => {
    const one = b.s.h.add({ imported: true });
    const two = b.s.h.add({ imported: true });
    await b.s.h.disks.ready;
    b.folder("", { entries: [fileEntry("a")] });

    await b.browse.listFiles(one.poolId, live());
    await b.browse.listFiles(one.poolId, live());
    await b.browse.listFiles(two.poolId, live());
    expect(browseLeases(one)).toHaveLength(1);
    expect(browseLeases(two)).toHaveLength(1);
    expect(b.s.h.disks.getPool(one.poolId)?.leases.filter((lease) => lease.kind === "browse")).toHaveLength(1);

    b.browse.endBrowsing(one.poolId);
    expect(browseLeases(one)).toEqual([]);
    expect(browseLeases(two)).toHaveLength(1);
    // A Disk's id is not a Pool's.
    expect((await failure(b.browse.listFiles(one.id, live()))).code).toBe("not-found");
  });

  it("ends 10 minutes after the last request, and the next request opens a new one", async () => {
    const disk = await b.awakeDisk();
    b.s.seed(disk.poolName, { name: SNAPSHOT, createdAt: "2026-03-01T00:00:00Z" });
    b.folder("", { entries: [fileEntry("a")] }, SNAPSHOT);
    b.folder("", { entries: [] });
    // A run keeps the disk awake once the browse lease ends.
    b.s.h.disks.leases.acquireRun(disk.poolId, { runId: "r1", keepAwake: false });
    await b.browse.listFiles(disk.poolId, inSnapshot());
    const [first] = browseLeases(disk);
    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(new Set([`${disk.poolName}@${SNAPSHOT}`]));

    await tick(10 * MINUTE);

    expect(browseLeases(disk)).toEqual([]);
    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(new Set());
    await b.browse.listFiles(disk.poolId, live());
    expect(browseLeases(disk)).toHaveLength(1);
    expect(browseLeases(disk)[0]?.id).not.toBe(first?.id);
  });

  it("refuses an in-flight listing with session-ended when the session ends", async () => {
    const disk = await b.awakeDisk();
    b.folder("", { entries: [] });
    b.folder("slow", "hang");
    await b.browse.listFiles(disk.poolId, live());

    const pending = failure(b.browse.listFiles(disk.poolId, live("slow")));
    await tick(0);
    b.browse.endBrowsing(disk.poolId);

    expect((await pending).code).toBe("session-ended");
    expect(browseLeases(disk)).toEqual([]);
  });

  it("aborts an open download when browsing ends, and when the disk is put to sleep", async () => {
    const disk = await b.awakeDisk();
    const first = await openRead(disk);
    const firstEnd = destroyed(first.stream);
    b.reads[0]?.body.write(Buffer.alloc(10));
    b.browse.endBrowsing(disk.poolId);
    expect(await firstEnd).toMatchObject({ code: "session-ended" });
    expect(b.reads[0]?.body.destroyed).toBe(true);

    const second = await openRead(disk);
    const secondEnd = destroyed(second.stream);
    await b.s.h.disks.sleep(disk.id, { endBrowsing: true });
    expect(await secondEnd).toMatchObject({ code: "session-ended" });
    expect(b.s.h.disks.state(disk.id).power).toBe("asleep");
    expect((await failure(b.browse.listFiles(disk.poolId, live()))).code).toBe("asleep");
  });

  it("keeps the lease alive while a long download runs", async () => {
    const disk = await b.awakeDisk();
    const read = await openRead(disk, 1_000_000);
    read.stream.resume();
    for (let halfMinute = 0; halfMinute < 30; halfMinute += 1) {
      b.reads[0]?.body.write(Buffer.alloc(1000));
      await tick(MINUTE / 2);
    }
    expect(browseLeases(disk)).toHaveLength(1);
    expect(read.stream.destroyed).toBe(false);

    b.reads[0]?.body.end();
    await tick(0);
    // Without downloads the lease runs out 10 minutes after the last touch.
    await tick(10 * MINUTE);
    expect(browseLeases(disk)).toEqual([]);
  });

  it("aborts a download after a minute without a byte", async () => {
    const disk = await b.awakeDisk();
    const read = await openRead(disk);
    read.stream.resume();
    const ended = destroyed(read.stream);
    b.reads[0]?.body.write(Buffer.alloc(10));
    await tick(MINUTE - 1);
    expect(read.stream.destroyed).toBe(false);
    b.reads[0]?.body.write(Buffer.alloc(10));
    await tick(MINUTE);

    expect(await ended).toMatchObject({ code: "timed-out" });
    expect(b.reads[0]?.body.destroyed).toBe(true);
  });

  it("aborts a download when the request's signal aborts", async () => {
    const disk = await b.awakeDisk();
    const request = new AbortController();
    const read = await openRead(disk, 1000, request.signal);
    const ended = destroyed(read.stream);
    request.abort();
    await ended;
    expect(b.reads[0]?.body.destroyed).toBe(true);
  });

  it("reports each dataset@name read until the session ends, to the snapshots service", async () => {
    const register = vi.spyOn(b.s.snapshots, "registerViewedProvider");
    const disk = await b.awakeDisk();
    b.s.seed(disk.poolName, { name: SNAPSHOT, createdAt: "2026-03-01T00:00:00Z" });
    b.stats.set("f", fileEntry("f"));
    b.stats.set("data/g", fileEntry("g"));
    await b.browse.statFile(disk.poolId, { snapshot: SNAPSHOT, path: "f" });
    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(new Set([`${disk.poolName}@${SNAPSHOT}`]));
    await b.browse.statFile(disk.poolId, { snapshot: SNAPSHOT, path: "data/g" });
    const both = new Set([`${disk.poolName}@${SNAPSHOT}`, `${disk.poolName}/data@${SNAPSHOT}`]);
    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(both);
    const [provider] = register.mock.calls.map(([registered]) => registered);
    expect(provider?.(disk.poolId)).toEqual(both);

    b.browse.endBrowsing(disk.poolId);
    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(new Set());
    expect(provider?.(disk.poolId)).toEqual(new Set());
  });
});

describe("the disk's state", () => {
  it("refuses an unknown pool, an asleep, unplugged, waking or locked one, and never wakes it", async () => {
    expect((await failure(b.browse.listFiles("nope", live()))).code).toBe("not-found");
    expect(() => b.browse.endBrowsing("nope")).toThrow(expect.objectContaining({ code: "not-found" }));

    const asleep = b.s.h.add();
    const unplugged = b.s.h.add({ plugged: false });
    await b.s.h.disks.ready;
    expect((await failure(b.browse.listFiles(asleep.poolId, live()))).code).toBe("asleep");
    expect((await failure(b.browse.statFile(unplugged.poolId, { path: "f" }))).code).toBe("asleep");
    expect(b.s.h.client.callsTo("usb.bind")).toEqual([]);

    const slow = b.s.h.add({ poolPresent: false });
    void b.s.h.disks.wake(slow.id);
    await tick(0);
    expect(b.s.h.disks.state(slow.id).power).toBe("waking");
    expect((await failure(b.browse.listFiles(slow.poolId, live()))).code).toBe("waking");

    const locked = b.s.h.add({ imported: true, datasets: [{ name: "secret", encrypted: true }] });
    await tick(5000);
    await b.s.h.disks.wake(locked.id);
    expect((await failure(b.browse.listFiles(locked.poolId, live()))).code).toBe("locked");
    expect(browseLeases(locked)).toEqual([]);
  });

  it("maps the helper's refusals", async () => {
    const disk = await b.awakeDisk();
    const anyMessage = expect.any(String);
    const cases: [HelperError | HelperUnavailable, string][] = [
      [new HelperError("NotFound", `Dataset ${disk.poolName} has no snapshot nope.`), "snapshot-not-found"],
      [new HelperError("NotFound", `Dataset ${disk.poolName}/gone does not exist.`), "dataset-not-found"],
      [new HelperError("NotAllowed", `Dataset ${disk.poolName}/vol is a zvol: it has no files.`), "not-browsable"],
      [new HelperError("NotAllowed", `Dataset ${disk.poolName}/data is not mounted.`), "not-browsable"],
      [new HelperError("NotFound", "No such file or directory."), "not-found"],
      [new HelperError("NotFound", `Pool ${disk.poolName} is not imported.`), "asleep"],
      [new HelperError("CommandFailed", "The snapshot directory can't be opened (ENOENT)."), "host-error"],
      [new HelperError("NotAllowed", "Not a directory."), "not-a-directory"],
      [new HelperError("NotAllowed", "The path is not a plain relative path."), "invalid-path"],
      [new HelperError("NotAllowed", `Pool ${disk.poolName} is locked: it has encrypted datasets.`), "locked"],
      [new HelperError("TimedOut", "Too slow."), "timed-out"],
      [new HelperUnavailable("Gone."), "helper-unavailable"],
    ];
    for (const [error, code] of cases) {
      b.s.h.client.failNext("dataset.list", error);
      const refused = await failure(b.browse.listFiles(disk.poolId, live()));
      expect([refused.code, refused.message]).toEqual([code, code === "host-error" ? error.message : anyMessage]);
    }
  });
});

describe("listing", () => {
  it("sorts folders and datasets first, then by name as people read it, and pages by 500", async () => {
    const disk = await b.awakeDisk();
    const files = Array.from({ length: 1001 }, (_, index) => fileEntry(`file${index}`));
    b.folder("", {
      entries: [
        fileEntry("b"),
        fileEntry("B"),
        fileEntry("data", { kind: "directory" }),
        fileEntry("Zed", { kind: "directory" }),
        ...files,
      ],
    });

    const first = await b.browse.listFiles(disk.poolId, live());

    expect(first).toMatchObject({
      scope: { dataset: null },
      view: {},
      path: "",
      page: 1,
      pageCount: 3,
      total: 1005,
      truncated: false,
      notInSnapshot: false,
      inSnapshotBelow: [],
    });
    expect(first.entries).toHaveLength(BROWSE_PAGE_SIZE);
    expect(names(first.entries.slice(0, 6))).toEqual(["data", "Zed", "B", "b", "file0", "file1"]);
    expect(first.entries[0]?.type).toBe("dataset");
    expect(first.entries[1]?.type).toBe("directory");
    expect(first.entries[5 + 9]?.name).toBe("file10");
    const last = await b.browse.listFiles(disk.poolId, live("", 3));
    expect(names(last.entries)).toEqual(["file996", "file997", "file998", "file999", "file1000"]);
    const past = await b.browse.listFiles(disk.poolId, live("", 9));
    expect(past).toMatchObject({ entries: [], page: 9, pageCount: 3, total: 1005 });
  });

  it("reads the folder again for page 1 and serves later pages from the session's cache", async () => {
    const disk = await b.awakeDisk();
    const entries = Array.from({ length: 600 }, (_, index) => fileEntry(`f${String(index).padStart(3, "0")}`));
    b.folder("", { entries });
    await b.browse.listFiles(disk.poolId, live());
    b.folder("", { entries: [fileEntry("a-new-one"), ...entries] });

    const second = await b.browse.listFiles(disk.poolId, live("", 2));
    expect(b.listings).toEqual([`${disk.poolName} live:`]);
    expect(second.total).toBe(600);

    const again = await b.browse.listFiles(disk.poolId, live());
    expect(b.listings).toEqual([`${disk.poolName} live:`, `${disk.poolName} live:`]);
    expect(again.entries[0]?.name).toBe("a-new-one");
  });

  it("keeps the last 4 listings and reads a page again when its listing fell out", async () => {
    const disk = await b.awakeDisk();
    for (const path of ["a", "b", "c", "d", "e"]) {
      b.folder(path, { entries: [fileEntry("x")] });
      await b.browse.listFiles(disk.poolId, live(path));
    }
    b.listings.length = 0;
    await b.browse.listFiles(disk.poolId, live("b", 2));
    await b.browse.listFiles(disk.poolId, live("a", 2));
    expect(b.listings).toEqual([`${disk.poolName} live:a`]);
  });

  it("keeps the disk's order for a folder over the cap, with truncated", async () => {
    const disk = await b.awakeDisk();
    b.folder("big", { entries: [fileEntry("z"), fileEntry("a"), fileEntry("m")], truncated: true });

    const page = await b.browse.listFiles(disk.poolId, live("big"));

    expect(names(page.entries)).toEqual(["z", "a", "m"]);
    expect(page).toMatchObject({ truncated: true, total: 3 });
  });

  it("marks a folder of a dataset without that snapshot", async () => {
    const disk = await b.awakeDisk();
    b.s.h.zfsHost.addSnapshot({ dataset: disk.poolName, name: SNAPSHOT });
    b.folder("data", { entries: [], notInSnapshot: true }, SNAPSHOT);

    const page = await b.browse.listFiles(disk.poolId, inSnapshot("data"));

    expect(page).toMatchObject({
      view: { snapshot: SNAPSHOT },
      entries: [],
      notInSnapshot: true,
      inSnapshotBelow: [],
      pageCount: 1,
      total: 0,
    });
    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(new Set());
  });

  it("answers timed-out when the disk doesn't finish a listing within a minute", async () => {
    const disk = await b.awakeDisk();
    b.folder("stuck", "hang");

    const pending = failure(b.browse.listFiles(disk.poolId, live("stuck")));
    await tick(MINUTE - 1);
    await tick(1);

    expect((await pending).code).toBe("timed-out");
  });
});

const AUTOSNAP = "autosnap_2026-03-01_00:00:00_daily";

/** A pool like sanoid's: `backups` with `backups/vm` below it, `backups2` beside it, a volume and an unmounted one. */
async function sanoidDisk(): Promise<{ disk: KnownDisk; backups: string; vm: string }> {
  const disk = await b.awakeDisk({
    datasets: [
      { name: "backups" },
      { name: "backups/vm" },
      { name: "backups2" },
      { name: "vol", type: "zvol" },
      { name: "off", canMount: "off" },
    ],
  });
  return { disk, backups: `${disk.poolName}/backups`, vm: `${disk.poolName}/backups/vm` };
}

describe("the dataset scope", () => {
  it("browses a child dataset live from its own root", async () => {
    const { disk, backups } = await sanoidDisk();
    b.folder(
      "",
      { entries: [fileEntry("vm", { kind: "directory" }), fileEntry("plain", { kind: "directory" }), fileEntry("a")] },
      "live",
      backups,
    );

    const page = await b.browse.listFiles(disk.poolId, { dataset: backups, path: "", page: 1 });

    expect(page).toMatchObject({ scope: { dataset: backups }, view: {}, path: "", notInSnapshot: false, inSnapshotBelow: [] });
    expect(page.entries.map(({ name, type }) => [name, type])).toEqual([
      ["plain", "directory"],
      ["vm", "dataset"],
      ["a", "file"],
    ]);
    expect(b.listings).toEqual([`${backups} live:`]);
  });

  it("browses a dataset in its own Other snapshot, and records only the dataset read", async () => {
    const { disk, backups, vm } = await sanoidDisk();
    b.s.h.zfsHost.addSnapshot({ dataset: backups, name: AUTOSNAP });
    b.folder("", { entries: [fileEntry("old.txt")] }, AUTOSNAP, backups);
    b.folder("vm", { entries: [], notInSnapshot: true }, AUTOSNAP, backups);

    const root = await b.browse.listFiles(disk.poolId, { dataset: backups, snapshot: AUTOSNAP, path: "", page: 1 });
    expect(root).toMatchObject({ scope: { dataset: backups }, view: { snapshot: AUTOSNAP }, notInSnapshot: false });
    expect(names(root.entries)).toEqual(["old.txt"]);
    const child = await b.browse.listFiles(disk.poolId, { dataset: backups, snapshot: AUTOSNAP, path: "vm", page: 1 });
    expect(child).toMatchObject({ notInSnapshot: true, inSnapshotBelow: [] });

    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(new Set([`${backups}@${AUTOSNAP}`]));
    expect(b.browse.viewedSnapshots(disk.poolId).has(`${vm}@${AUTOSNAP}`)).toBe(false);
  });

  it("points a whole-disk root without the snapshot to the datasets below that hold it", async () => {
    const { disk, backups, vm } = await sanoidDisk();
    for (const dataset of [backups, vm]) b.s.h.zfsHost.addSnapshot({ dataset, name: AUTOSNAP });
    b.folder("", { entries: [], notInSnapshot: true }, AUTOSNAP);
    b.folder("backups/vm", { entries: [fileEntry("disk.img")] }, AUTOSNAP);

    const root = await b.browse.listFiles(disk.poolId, { snapshot: AUTOSNAP, path: "", page: 1 });

    expect(root).toMatchObject({ scope: { dataset: null }, notInSnapshot: true, entries: [] });
    expect(root.inSnapshotBelow).toEqual([
      { dataset: backups, path: "backups" },
      { dataset: vm, path: "backups/vm" },
    ]);
    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(new Set());

    await b.browse.listFiles(disk.poolId, { snapshot: AUTOSNAP, path: "backups/vm", page: 1 });
    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(new Set([`${vm}@${AUTOSNAP}`]));
  });

  it("refuses a dataset the pool doesn't have, a volume, an unmounted one, and a snapshot no dataset in the scope has", async () => {
    const { disk, backups } = await sanoidDisk();
    b.s.h.zfsHost.addSnapshot({ dataset: disk.poolName, name: SNAPSHOT });
    b.s.h.zfsHost.addSnapshot({ dataset: `${disk.poolName}/backups2`, name: AUTOSNAP });
    const listIn = (dataset: string, snapshot?: string) =>
      failure(b.browse.listFiles(disk.poolId, { dataset, snapshot, path: "", page: 1 }));

    expect((await listIn(`${disk.poolName}/nope`)).code).toBe("dataset-not-found");
    expect((await listIn("other/backups")).code).toBe("dataset-not-found");
    expect((await failure(b.browse.statFile(disk.poolId, { dataset: `${disk.poolName}/nope`, path: "f" }))).code).toBe("dataset-not-found");
    expect(await listIn(`${disk.poolName}/vol`)).toMatchObject({ code: "not-browsable", message: expect.stringContaining("volume") });
    expect(await listIn(`${disk.poolName}/off`)).toMatchObject({ code: "not-browsable", message: expect.stringContaining("not mounted") });
    // The root's snapshot isn't below `backups`, and `backups2` only starts with the same name.
    expect((await listIn(backups, SNAPSHOT)).code).toBe("snapshot-not-found");
    expect((await listIn(backups, AUTOSNAP)).code).toBe("snapshot-not-found");
    expect((await failure(b.browse.listFiles(disk.poolId, { snapshot: "notlost-nope", path: "", page: 1 }))).code).toBe(
      "snapshot-not-found",
    );
    expect(b.listings).toEqual([]);
    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(new Set());
  });

  it("keeps the listings of each scope apart", async () => {
    const { disk, backups } = await sanoidDisk();
    b.folder("", { entries: [fileEntry("whole")] });
    b.folder("", { entries: [fileEntry("scoped")] }, "live", backups);
    await b.browse.listFiles(disk.poolId, live());

    const second = await b.browse.listFiles(disk.poolId, { dataset: backups, path: "", page: 2 });

    expect(second).toMatchObject({ scope: { dataset: backups }, total: 1 });
    expect(b.listings).toEqual([`${disk.poolName} live:`, `${backups} live:`]);
  });

  it("downloads from a dataset scope's snapshot, and records the dataset the file is in", async () => {
    const { disk, backups, vm } = await sanoidDisk();
    b.stats.set("vm/disk.img", fileEntry("disk.img", { size: 4 }));

    const target = { dataset: backups, snapshot: AUTOSNAP, path: "vm/disk.img" };
    expect(await b.browse.statFile(disk.poolId, target)).toMatchObject({ name: "disk.img", sizeBytes: 4 });
    const read = await b.browse.readFile(disk.poolId, target, { start: 0, length: 4 }, new AbortController().signal);
    read.stream.resume();

    expect(b.reads[0]?.args).toEqual({
      dataset: backups,
      view: { snapshot: AUTOSNAP },
      path: "vm/disk.img",
      range: { start: 0, length: 4 },
    });
    expect(b.browse.viewedSnapshots(disk.poolId)).toEqual(new Set([`${vm}@${AUTOSNAP}`]));
    b.reads[0]?.body.end();
  });
});

describe("downloads", () => {
  it("refuses anything but a regular file with a UTF-8 name, and says why", async () => {
    const disk = await b.awakeDisk();
    const refusals: [string, Partial<FileEntry>, string][] = [
      ["link", { kind: "symlink", linkTarget: "x" }, "symbolic link"],
      ["pipe", { kind: "special" }, "special file"],
      ["folder", { kind: "directory" }, "folder"],
      ["bad", { nameIsUtf8: false, nameBase64: "Yv9h" }, "UTF-8"],
      ["closed", { error: "Permission denied" }, "Permission denied"],
    ];
    for (const [path, fields, words] of refusals) {
      b.stats.set(path, fileEntry(path, fields));
      const refused = await failure(b.browse.statFile(disk.poolId, { path }));
      expect([path, refused.code]).toEqual([path, "not-downloadable"]);
      expect(refused.message).toContain(words);
    }
    b.stats.set("dir/ok.txt", fileEntry("ok.txt", { size: 5, modifiedAt: "2026-02-01T00:00:00.000Z" }));
    expect(await b.browse.statFile(disk.poolId, { path: "dir/ok.txt" })).toEqual({
      name: "ok.txt",
      sizeBytes: 5,
      modifiedAt: new Date("2026-02-01T00:00:00.000Z"),
    });
  });
});
