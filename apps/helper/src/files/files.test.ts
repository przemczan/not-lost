import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, renameSync, rmSync, symlinkSync, writeFileSync, chmodSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { FILE_LIST_BATCH_SIZE, FILE_LIST_MAX_ENTRIES, helperOperations, type FileEntry } from "@notlost/contracts";
import type { FakeDatasetSeed } from "@notlost/host/fakes";
import { afterEach, describe, expect, it } from "vitest";
import type { HelperContext } from "../context.ts";
import { HelperFailure } from "../failure.ts";
import { createFilesHandlers, type FilesOptions } from "../operations/files.ts";
import { createTestHost, type TestHost } from "../testing/context.ts";
import type { EntriesReply, FileReply } from "../types.ts";

const POOL = "tank";
const SNAPSHOT = "notlost-manual-20260101T000000Z";
/** A snapshot another tool made, such as sanoid's, on one dataset alone (snapshots 0005). */
const OTHER = "autosnap_2026-01-01_00:00:00_daily";
const signal = new AbortController().signal;
const directories: string[] = [];

interface Fixture {
  readonly host: TestHost;
  readonly context: HelperContext;
  /** The pool's root dataset mountpoint. */
  readonly root: string;
  /** The nested dataset `tank/data` mounted at `root/data`. */
  readonly data: string;
  readonly outside: string;
  readonly handlers: (options?: FilesOptions) => ReturnType<typeof createFilesHandlers>;
}

function fixture(
  overrides: {
    readonly encrypted?: boolean;
    readonly protectedPools?: string[];
    readonly rootPool?: string;
    /** More datasets of the pool, given the root dataset's mountpoint. */
    readonly datasets?: (root: string) => readonly FakeDatasetSeed[];
  } = {},
): Fixture {
  const tmpDir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "files-"));
  directories.push(tmpDir);
  const root = join(tmpDir, "tank");
  const data = join(root, "data");
  const outside = join(tmpDir, "outside");
  mkdirSync(data, { recursive: true });
  mkdirSync(outside);
  const host = createTestHost({ tmpDir, protectedPools: overrides.protectedPools ?? [], rootPool: overrides.rootPool ?? null });
  const datasets: FakeDatasetSeed[] = [
    { name: "", mountpoint: root },
    { name: "data", mountpoint: data, encrypted: overrides.encrypted ?? false },
    ...(overrides.datasets?.(root) ?? []),
  ];
  const guid = host.fakes.zfsHost.addPool({ name: POOL, imported: true, datasets });
  host.seedDisk({ poolName: POOL, poolGuid: guid });
  host.fakes.zfsHost.addSnapshot({ dataset: POOL, name: SNAPSHOT });
  return { host, context: host.context, root, data, outside, handlers: (options) => createFilesHandlers(host.context, options) };
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    try {
      chmodSync(directory, 0o700);
    } catch {
      // Already gone.
    }
    rmSync(directory, { recursive: true, force: true });
  }
});

const live = (path: string, dataset = POOL) => ({ dataset, view: "live" as const, path });
const inSnapshot = (path: string, snapshot = SNAPSHOT, dataset = POOL) => ({ dataset, view: { snapshot }, path });

async function collect(reply: EntriesReply): Promise<FileEntry[]> {
  const entries: FileEntry[] = [];
  for await (const batch of reply.batches) entries.push(...batch);
  return entries;
}

async function bytesOf(reply: FileReply): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of reply.body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function failureOf(promise: Promise<unknown>): Promise<HelperFailure> {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  if (!(error instanceof HelperFailure)) throw new Error("Expected a failure.");
  return error;
}

/** The descriptors of this process that point at a path under `directory`. */
function openDescriptorsUnder(directory: string): string[] {
  const targets: string[] = [];
  for (const descriptor of readdirSync("/proc/self/fd")) {
    try {
      const target = readlinkSync(`/proc/self/fd/${descriptor}`);
      if (target === directory || target.startsWith(`${directory}/`)) targets.push(target);
    } catch {
      // The descriptor closed meanwhile (or was the directory read itself).
    }
  }
  return targets;
}

describe("path rules", () => {
  it("refuses .., empty parts and NUL in the schema and again in the code", async () => {
    const schema = helperOperations["files.read"].arguments;
    for (const path of ["..", "a/../b", "a//b", "./a", "a\0b", "/abs"]) {
      expect(schema.safeParse({ ...live(path) }).success).toBe(false);
    }
    const { handlers } = fixture();
    for (const path of ["..", "a/../b", "a//b", "a\0b", "x/./y", "/abs", "a".repeat(5000)]) {
      expect((await failureOf(handlers()["files.read"](live(path), { signal }))).code).toBe("NotAllowed");
    }
  });
});

describe("pool and dataset rules", () => {
  it("refuses a dataset of an unknown pool, a pool not imported and system pools", async () => {
    const { host, handlers } = fixture({ protectedPools: ["boot"], rootPool: "rpool" });
    host.fakes.zfsHost.addPool({ name: "other", imported: true });
    host.fakes.zfsHost.addPool({ name: "off", imported: false });
    host.fakes.zfsHost.addPool({ name: "boot", imported: true });
    host.fakes.zfsHost.addPool({ name: "rpool", imported: true });
    const list = (dataset: string) => handlers()["files.list"](live("", dataset), { signal });
    expect((await failureOf(list("other"))).code).toBe("NotAllowed");
    expect((await failureOf(list("off"))).code).toBe("NotFound");
    expect((await failureOf(list("boot"))).code).toBe("NotAllowed");
    expect((await failureOf(list("rpool"))).code).toBe("NotAllowed");
    expect((await failureOf(list("rpool/data"))).code).toBe("NotAllowed");
  });

  it("refuses a dataset its pool does not list", async () => {
    const { root, handlers } = fixture();
    mkdirSync(join(root, "ghost"));
    expect((await failureOf(handlers()["files.list"](live("", `${POOL}/ghost`), { signal }))).code).toBe("NotFound");
  });

  it("refuses a volume and a filesystem that is not mounted", async () => {
    const { handlers } = fixture({
      datasets: (poolRoot) => [
        { name: "vm", type: "volume" },
        { name: "cold", canMount: "noauto", mountpoint: join(poolRoot, "cold") },
        { name: "hidden", canMount: "off", mountpoint: join(poolRoot, "hidden") },
        { name: "legacy", mountpoint: null },
      ],
    });
    for (const dataset of ["vm", "cold", "hidden", "legacy"]) {
      const failure = await failureOf(handlers()["files.list"](live("", `${POOL}/${dataset}`), { signal }));
      expect(failure.code).toBe("NotAllowed");
    }
    expect((await failureOf(handlers()["files.read"](live("f", `${POOL}/vm`), { signal }))).message).toContain("volume");
  });

  it("refuses a pool with an encrypted dataset as locked", async () => {
    const { handlers } = fixture({ encrypted: true });
    const failure = await failureOf(handlers()["files.list"](live(""), { signal }));
    expect(failure.code).toBe("NotAllowed");
    expect(failure.message).toContain("locked");
  });
});

describe("symlinks and races", () => {
  it("refuses a symlink in the middle and at the end", async () => {
    const { root, outside, handlers } = fixture();
    writeFileSync(join(outside, "secret"), "secret");
    symlinkSync(outside, join(root, "link"));
    symlinkSync(join(outside, "secret"), join(root, "final"));
    expect((await failureOf(handlers()["files.read"](live("link/secret"), { signal }))).code).toBe("NotAllowed");
    expect((await failureOf(handlers()["files.read"](live("final"), { signal }))).code).toBe("NotAllowed");
    expect((await failureOf(handlers()["files.list"](live("link"), { signal }))).code).toBe("NotAllowed");
    expect((await failureOf(handlers()["files.stat"](live("link/secret"), { signal }))).code).toBe("NotAllowed");
  });

  it("stat of a final symlink returns the link without following it", async () => {
    const { root, outside, handlers } = fixture();
    symlinkSync(join(outside, "nowhere"), join(root, "dangling"));
    const { entry } = await handlers()["files.stat"](live("dangling"), { signal });
    expect(entry).toMatchObject({ name: "dangling", kind: "symlink", linkTarget: join(outside, "nowhere"), size: 0 });
  });

  it("refuses a directory swapped for a symlink after the lstat walk", async () => {
    const { root, outside, handlers } = fixture();
    mkdirSync(join(root, "a"));
    writeFileSync(join(root, "a", "f"), "inside");
    writeFileSync(join(outside, "f"), "outside");
    let swapped = false;
    const hooks = {
      beforeOpen: () => {
        renameSync(join(root, "a"), join(root, "a.moved"));
        symlinkSync(outside, join(root, "a"));
        swapped = true;
      },
    };
    const failure = await failureOf(handlers({ hooks })["files.read"](live("a/f"), { signal }));
    expect(swapped).toBe(true);
    expect(failure.code).toBe("NotAllowed");
    expect(openDescriptorsUnder(root)).toEqual([]);
  });

  it("refuses a directory swapped for a symlink when listing", async () => {
    const { root, outside, handlers } = fixture();
    mkdirSync(join(root, "a"));
    const hooks = {
      beforeOpen: () => {
        renameSync(join(root, "a"), join(root, "a.moved"));
        symlinkSync(outside, join(root, "a"));
      },
    };
    expect((await failureOf(handlers({ hooks })["files.list"](live("a"), { signal }))).code).toBe("NotAllowed");
  });

  it("refuses a file swapped for a symlink after the lstat walk", async () => {
    const { root, outside, handlers } = fixture();
    writeFileSync(join(root, "f"), "inside");
    writeFileSync(join(outside, "f"), "outside");
    const hooks = {
      beforeOpen: () => {
        renameSync(join(root, "f"), join(root, "f.moved"));
        symlinkSync(join(outside, "f"), join(root, "f"));
      },
    };
    expect((await failureOf(handlers({ hooks })["files.read"](live("f"), { signal }))).code).toBe("NotAllowed");
  });

  it("refuses a file swapped for a FIFO without blocking", async () => {
    const { root, handlers } = fixture();
    writeFileSync(join(root, "f"), "inside");
    const hooks = {
      beforeOpen: () => {
        renameSync(join(root, "f"), join(root, "f.moved"));
        execFileSync("mkfifo", [join(root, "f")]);
      },
    };
    expect((await failureOf(handlers({ hooks })["files.read"](live("f"), { signal }))).code).toBe("NotAllowed");
    expect(openDescriptorsUnder(root)).toEqual([]);
  });
});

describe("special files", () => {
  it("never opens a FIFO and lists it as special", async () => {
    const { root, handlers } = fixture();
    execFileSync("mkfifo", [join(root, "pipe")]);
    const started = Date.now();
    expect((await failureOf(handlers()["files.read"](live("pipe"), { signal }))).code).toBe("NotAllowed");
    expect(Date.now() - started).toBeLessThan(1000);
    expect((await failureOf(handlers()["files.list"](live("pipe"), { signal }))).code).toBe("NotAllowed");
    const entries = await collect(await handlers()["files.list"](live(""), { signal }));
    expect(entries.find((entry) => entry.name === "pipe")).toMatchObject({ kind: "special", size: 0 });
    expect((await handlers()["files.stat"](live("pipe"), { signal })).entry.kind).toBe("special");
  });

  it("lists a socket and a device node as special", async () => {
    const { root, handlers } = fixture();
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(join(root, "sock"), resolve));
    try {
      let hasDevice = true;
      try {
        execFileSync("mknod", [join(root, "dev"), "c", "1", "3"]);
      } catch {
        hasDevice = false;
      }
      const entries = await collect(await handlers()["files.list"](live(""), { signal }));
      expect(entries.find((entry) => entry.name === "sock")?.kind).toBe("special");
      expect(hasDevice ? entries.find((entry) => entry.name === "dev")?.kind : "special").toBe("special");
      expect((await failureOf(handlers()["files.read"](live("sock"), { signal }))).code).toBe("NotAllowed");
      const deviceCode = hasDevice ? (await failureOf(handlers()["files.read"](live("dev"), { signal }))).code : "NotAllowed";
      expect(deviceCode).toBe("NotAllowed");
    } finally {
      server.close();
    }
  });
});

describe("files.list", () => {
  it("lists files, directories and links with their details", async () => {
    const { root, handlers } = fixture();
    writeFileSync(join(root, "file.txt"), "12345");
    mkdirSync(join(root, "folder"));
    symlinkSync("target/elsewhere", join(root, "link"));
    const entries = await collect(await handlers()["files.list"](live(""), { signal }));
    const byName = Object.fromEntries(entries.map((entry) => [entry.name, entry]));
    expect(byName["file.txt"]).toMatchObject({ kind: "file", size: 5, nameIsUtf8: true, nameBase64: null, linkTarget: null, error: null });
    expect(byName["file.txt"]?.modifiedAt).toMatch(/^\d{4}-/);
    expect(byName["folder"]).toMatchObject({ kind: "directory", size: 0 });
    expect(byName["link"]).toMatchObject({ kind: "symlink", linkTarget: "target/elsewhere", size: 0 });
    expect(byName["data"]?.kind).toBe("directory");
  });

  it("lists a name that is not UTF-8 with its bytes in base64", async () => {
    const { root, handlers } = fixture();
    const badName = Buffer.from([0x62, 0xff, 0x61]);
    writeFileSync(Buffer.concat([Buffer.from(`${root}/`), badName]), "x");
    const entries = await collect(await handlers()["files.list"](live(""), { signal }));
    const entry = entries.find((candidate) => !candidate.nameIsUtf8);
    expect(entry).toMatchObject({ name: "b�a", nameIsUtf8: false, nameBase64: badName.toString("base64"), kind: "file", size: 1 });
  });

  it("answers in batches of 500 and stops at the cap", async () => {
    const { root, handlers } = fixture();
    mkdirSync(join(root, "many"));
    for (let index = 0; index < 1203; index += 1) writeFileSync(join(root, "many", `f${index}`), "");
    const reply = await handlers({ maxEntries: 1100 })["files.list"](live("many"), { signal });
    const sizes: number[] = [];
    for await (const batch of reply.batches) sizes.push(batch.length);
    expect(sizes).toEqual([FILE_LIST_BATCH_SIZE, FILE_LIST_BATCH_SIZE, 100]);
    expect(reply.truncated()).toBe(true);
  });

  it("is not truncated when the directory holds exactly the cap", async () => {
    const { root, handlers } = fixture();
    mkdirSync(join(root, "many"));
    for (let index = 0; index < 20; index += 1) writeFileSync(join(root, "many", `f${index}`), "");
    const reply = await handlers({ maxEntries: 20 })["files.list"](live("many"), { signal });
    expect(await collect(reply)).toHaveLength(20);
    expect(reply.truncated()).toBe(false);
  });

  it("caps a real directory of 50,010 files at 50,000", { timeout: 120_000 }, async () => {
    const { root, handlers } = fixture();
    mkdirSync(join(root, "huge"));
    for (let index = 0; index < FILE_LIST_MAX_ENTRIES + 10; index += 1) writeFileSync(join(root, "huge", `f${index}`), "");
    const reply = await handlers()["files.list"](live("huge"), { signal });
    let total = 0;
    let largest = 0;
    for await (const batch of reply.batches) {
      total += batch.length;
      largest = Math.max(largest, batch.length);
    }
    expect(total).toBe(FILE_LIST_MAX_ENTRIES);
    expect(largest).toBe(FILE_LIST_BATCH_SIZE);
    expect(reply.truncated()).toBe(true);
  });

  it("skips an entry that vanishes between readdir and lstat", async () => {
    const { root, handlers } = fixture();
    writeFileSync(join(root, "stay"), "");
    writeFileSync(join(root, "gone"), "");
    const readers = {
      lstat: async (path: Buffer | string) => {
        if (Buffer.from(path).toString().endsWith("/gone")) throw Object.assign(new Error("gone"), { code: "ENOENT" });
        const { lstat } = await import("node:fs/promises");
        return lstat(path);
      },
      readlink: async () => "",
    };
    const names = (await collect(await handlers({ readers })["files.list"](live(""), { signal }))).map((entry) => entry.name);
    expect(names).toContain("stay");
    expect(names).not.toContain("gone");
  });

  it("marks an entry whose lstat fails with EIO", async () => {
    const { root, handlers } = fixture();
    writeFileSync(join(root, "bad"), "");
    const readers = {
      lstat: async () => {
        throw Object.assign(new Error("io"), { code: "EIO" });
      },
      readlink: async () => "",
    };
    const entries = await collect(await handlers({ readers })["files.list"](live(""), { signal }));
    expect(entries.find((entry) => entry.name === "bad")).toMatchObject({
      kind: "file",
      size: 0,
      modifiedAt: null,
      error: "Input/output error",
    });
  });

  it.skipIf(process.getuid?.() === 0)("marks entries of a directory that cannot be searched", async () => {
    const { root, handlers } = fixture();
    mkdirSync(join(root, "closed"));
    writeFileSync(join(root, "closed", "x"), "");
    chmodSync(join(root, "closed"), 0o444);
    const entries = await collect(await handlers()["files.list"](live("closed"), { signal }));
    expect(entries.find((entry) => entry.name === "x")?.error).toBe("Permission denied");
    chmodSync(join(root, "closed"), 0o700);
  });

  it.skipIf(process.getuid?.() === 0)("refuses a directory that cannot be read", async () => {
    const { root, handlers } = fixture();
    mkdirSync(join(root, "locked"));
    chmodSync(join(root, "locked"), 0o000);
    expect((await failureOf(handlers()["files.list"](live("locked"), { signal }))).code).toBe("NotAllowed");
    chmodSync(join(root, "locked"), 0o700);
  });

  it("refuses a file and reports a missing path", async () => {
    const { root, handlers } = fixture();
    writeFileSync(join(root, "f"), "");
    expect((await failureOf(handlers()["files.list"](live("f"), { signal }))).code).toBe("NotAllowed");
    expect((await failureOf(handlers()["files.list"](live("missing"), { signal }))).code).toBe("NotFound");
    expect((await failureOf(handlers()["files.list"](live("f/deeper"), { signal }))).code).toBe("NotFound");
  });

  it("closes the directory descriptor when the consumer stops early", async () => {
    const { root, handlers } = fixture();
    for (let index = 0; index < 10; index += 1) writeFileSync(join(root, `f${index}`), "");
    const reply = await handlers()["files.list"](live(""), { signal });
    for await (const batch of reply.batches) {
      expect(batch.length).toBeGreaterThan(0);
      break;
    }
    expect(openDescriptorsUnder(root)).toEqual([]);
  });
});

describe("files.stat", () => {
  it("describes the root, a file and a nested dataset root", async () => {
    const { root, data, handlers } = fixture();
    writeFileSync(join(root, "f"), "abc");
    writeFileSync(join(data, "g"), "abcd");
    expect((await handlers()["files.stat"](live(""), { signal })).entry).toMatchObject({ name: "", kind: "directory" });
    expect((await handlers()["files.stat"](live("f"), { signal })).entry).toMatchObject({ name: "f", kind: "file", size: 3 });
    expect((await handlers()["files.stat"](live("data"), { signal })).entry).toMatchObject({ name: "data", kind: "directory" });
    expect((await handlers()["files.stat"](live("data/g"), { signal })).entry).toMatchObject({ name: "g", size: 4 });
    expect((await failureOf(handlers()["files.stat"](live("nope"), { signal }))).code).toBe("NotFound");
  });
});

describe("files.read", () => {
  const content = Buffer.from("0123456789".repeat(100));

  it("reads a whole file and honours ranges", async () => {
    const { root, handlers } = fixture();
    writeFileSync(join(root, "f"), content);
    const read = async (range?: { start: number; length?: number }) => {
      const reply = await handlers()["files.read"]({ ...live("f"), ...(range ? { range } : {}) }, { signal });
      return { header: reply.header, bytes: await bytesOf(reply) };
    };
    const whole = await read();
    expect(whole.header).toEqual({ size: 1000, range: { start: 0, length: 1000 } });
    expect(whole.bytes.equals(content)).toBe(true);
    const fromStart = await read({ start: 995 });
    expect(fromStart.header.range).toEqual({ start: 995, length: 5 });
    expect(fromStart.bytes.equals(content.subarray(995))).toBe(true);
    const slice = await read({ start: 10, length: 20 });
    expect(slice.header.range).toEqual({ start: 10, length: 20 });
    expect(slice.bytes.equals(content.subarray(10, 30))).toBe(true);
    const clamped = await read({ start: 990, length: 500 });
    expect(clamped.header.range).toEqual({ start: 990, length: 10 });
    expect(clamped.bytes).toHaveLength(10);
    const atEnd = await read({ start: 1000 });
    expect(atEnd.header.range).toEqual({ start: 1000, length: 0 });
    expect(atEnd.bytes).toHaveLength(0);
    expect((await failureOf(handlers()["files.read"]({ ...live("f"), range: { start: 1001 } }, { signal }))).code).toBe("InvalidArguments");
  });

  it("streams a large file in several chunks and reads an empty file", async () => {
    const { root, handlers } = fixture();
    const large = Buffer.alloc(700_000, 7);
    writeFileSync(join(root, "large"), large);
    writeFileSync(join(root, "empty"), "");
    expect((await bytesOf(await handlers()["files.read"](live("large"), { signal }))).equals(large)).toBe(true);
    expect((await bytesOf(await handlers()["files.read"](live("empty"), { signal }))).length).toBe(0);
  });

  it("refuses a directory and reports a missing file", async () => {
    const { handlers } = fixture();
    expect((await failureOf(handlers()["files.read"](live(""), { signal }))).code).toBe("NotAllowed");
    expect((await failureOf(handlers()["files.read"](live("data"), { signal }))).code).toBe("NotAllowed");
    expect((await failureOf(handlers()["files.read"](live("missing"), { signal }))).code).toBe("NotFound");
  });

  it("closes the descriptor and ends the pool use when the body is destroyed", async () => {
    const { root, context, handlers } = fixture();
    writeFileSync(join(root, "f"), Buffer.alloc(2_000_000));
    const reply = await handlers()["files.read"](live("f"), { signal });
    expect(context.poolUse.isUsed(POOL)).toBe(true);
    expect(context.poolUse.usedBy(POOL)).toEqual(["files"]);
    expect(openDescriptorsUnder(root)).toEqual([join(root, "f")]);
    const closed = new Promise((resolve) => reply.body.once("close", resolve));
    reply.body.destroy();
    await closed;
    expect(openDescriptorsUnder(root)).toEqual([]);
    expect(context.poolUse.isUsed(POOL)).toBe(false);
  });

  it("ends the pool use when the body is read to the end", async () => {
    const { root, context, handlers } = fixture();
    writeFileSync(join(root, "f"), "abc");
    const reply = await handlers()["files.read"](live("f"), { signal });
    await bytesOf(reply);
    await new Promise((resolve) => setImmediate(resolve));
    expect(context.poolUse.isUsed(POOL)).toBe(false);
  });

  it("destroys the body when the call is aborted", async () => {
    const { root, context, handlers } = fixture();
    writeFileSync(join(root, "f"), Buffer.alloc(2_000_000));
    const controller = new AbortController();
    const reply = await handlers()["files.read"](live("f"), { signal: controller.signal });
    const closed = new Promise((resolve) => reply.body.once("close", resolve));
    controller.abort();
    await closed;
    expect(reply.body.destroyed).toBe(true);
    expect(openDescriptorsUnder(root)).toEqual([]);
    expect(context.poolUse.isUsed(POOL)).toBe(false);
  });

  it("fails with TimedOut when nobody consumes the body", async () => {
    const { root, context, handlers } = fixture();
    writeFileSync(join(root, "f"), Buffer.alloc(2_000_000));
    const reply = await handlers({ idleTimeoutMs: 50 })["files.read"](live("f"), { signal });
    const error = await new Promise<unknown>((resolve) => reply.body.once("error", resolve));
    expect(error).toBeInstanceOf(HelperFailure);
    expect(error instanceof HelperFailure ? error.code : undefined).toBe("TimedOut");
    await sleep(10);
    expect(openDescriptorsUnder(root)).toEqual([]);
    expect(context.poolUse.isUsed(POOL)).toBe(false);
  });

  it("does not time out a body that is consumed steadily", async () => {
    const { root, handlers } = fixture();
    writeFileSync(join(root, "f"), Buffer.alloc(1_000_000, 1));
    const reply = await handlers({ idleTimeoutMs: 200 })["files.read"](live("f"), { signal });
    expect(await bytesOf(reply)).toHaveLength(1_000_000);
  });
});

function createSnapshotDirectories(root: string): void {
  mkdirSync(join(root, ".zfs", "snapshot", SNAPSHOT), { recursive: true });
  mkdirSync(join(root, "data"), { recursive: true });
  writeFileSync(join(root, ".zfs", "snapshot", SNAPSHOT, "old.txt"), "old");
  mkdirSync(join(root, ".zfs", "snapshot", SNAPSHOT, "data"));
}

describe("views", () => {
  it("reads the snapshot view and lists a dataset without that snapshot as empty", async () => {
    const { root, handlers } = fixture();
    createSnapshotDirectories(root);
    writeFileSync(join(root, "new.txt"), "new");
    const names = (await collect(await handlers()["files.list"](inSnapshot(""), { signal }))).map((entry) => entry.name);
    expect(names.toSorted()).toEqual(["data", "old.txt"]);
    expect((await bytesOf(await handlers()["files.read"](inSnapshot("old.txt"), { signal }))).toString()).toBe("old");
    expect((await failureOf(handlers()["files.read"](inSnapshot("new.txt"), { signal }))).code).toBe("NotFound");
    // tank/data has no snapshot of that name.
    const notInSnapshot = await handlers()["files.list"](inSnapshot("data"), { signal });
    expect(notInSnapshot.notInSnapshot).toBe(true);
    expect(await collect(notInSnapshot)).toEqual([]);
    expect((await handlers()["files.list"](inSnapshot(""), { signal })).notInSnapshot).toBe(false);
    expect((await handlers()["files.stat"](inSnapshot("data"), { signal })).entry.kind).toBe("directory");
    expect((await failureOf(handlers()["files.read"](inSnapshot("data/x"), { signal }))).code).toBe("NotFound");
  });

  it("answers the host's error when a dataset has the snapshot but no snapshot directory, as with snapdir=disabled", async () => {
    const { handlers } = fixture();
    const failure = await failureOf(handlers()["files.list"](inSnapshot(""), { signal }));
    expect(failure.code).toBe("CommandFailed");
    expect(failure.message).toContain("ENOENT");
  });

  it("refuses an unknown snapshot name", async () => {
    const { handlers } = fixture();
    expect((await failureOf(handlers()["files.list"](inSnapshot("", "nope"), { signal }))).code).toBe("NotFound");
  });

  it("maps a path to the deepest dataset", async () => {
    const { root, data, handlers } = fixture();
    mkdirSync(join(root, "data", "deeper"), { recursive: true });
    writeFileSync(join(data, "deeper", "g"), "in data");
    expect((await bytesOf(await handlers()["files.read"](live("data/deeper/g"), { signal }))).toString()).toBe("in data");
    const names = (await collect(await handlers()["files.list"](live("data"), { signal }))).map((entry) => entry.name);
    expect(names).toEqual(["deeper"]);
  });

  it("reads each dataset's own snapshot directory", async () => {
    const { host, root, data, handlers } = fixture();
    host.fakes.zfsHost.addSnapshot({ dataset: `${POOL}/data`, name: SNAPSHOT });
    mkdirSync(join(root, ".zfs", "snapshot", SNAPSHOT), { recursive: true });
    mkdirSync(join(data, ".zfs", "snapshot", SNAPSHOT), { recursive: true });
    writeFileSync(join(data, ".zfs", "snapshot", SNAPSHOT, "child.txt"), "child");
    expect((await bytesOf(await handlers()["files.read"](inSnapshot("data/child.txt"), { signal }))).toString()).toBe("child");
  });
});

describe("dataset scope", () => {
  it("browses a child dataset at its own mountpoint, mapping paths to the datasets below it", async () => {
    const { root, data, context, handlers } = fixture({
      datasets: (poolRoot) => [{ name: "data/child", mountpoint: join(poolRoot, "data", "child") }],
    });
    const child = join(data, "child");
    mkdirSync(child);
    writeFileSync(join(data, "in-data.txt"), "data");
    writeFileSync(join(child, "in-child.txt"), "child");
    writeFileSync(join(root, "in-root.txt"), "root");
    const scope = `${POOL}/data`;
    const names = (await collect(await handlers()["files.list"](live("", scope), { signal }))).map((entry) => entry.name);
    expect(names.toSorted()).toEqual(["child", "in-data.txt"]);
    expect((await handlers()["files.stat"](live("", scope), { signal })).entry).toMatchObject({ name: "", kind: "directory" });
    expect((await failureOf(handlers()["files.read"](live("in-root.txt", scope), { signal }))).code).toBe("NotFound");
    const reply = await handlers()["files.read"](live("child/in-child.txt", scope), { signal });
    // A read marks the whole pool in use, whatever the scope.
    expect(context.poolUse.isUsed(POOL)).toBe(true);
    expect((await bytesOf(reply)).toString()).toBe("child");
  });

  it("shows an Other snapshot that only a child has, in its scope and below the root", async () => {
    const { host, data, handlers } = fixture({
      datasets: (poolRoot) => [{ name: "data/child", mountpoint: join(poolRoot, "data", "child") }],
    });
    host.fakes.zfsHost.addSnapshot({ dataset: `${POOL}/data`, name: OTHER });
    mkdirSync(join(data, "child"));
    mkdirSync(join(data, ".zfs", "snapshot", OTHER, "child"), { recursive: true });
    writeFileSync(join(data, ".zfs", "snapshot", OTHER, "old.txt"), "old");
    const scope = `${POOL}/data`;

    const inScope = await handlers()["files.list"](inSnapshot("", OTHER, scope), { signal });
    expect(inScope.notInSnapshot).toBe(false);
    expect((await collect(inScope)).map((entry) => entry.name).toSorted()).toEqual(["child", "old.txt"]);
    expect((await bytesOf(await handlers()["files.read"](inSnapshot("old.txt", OTHER, scope), { signal }))).toString()).toBe("old");
    // tank/data/child has no snapshot of that name.
    expect((await handlers()["files.list"](inSnapshot("child", OTHER, scope), { signal })).notInSnapshot).toBe(true);

    // In the whole disk's scope the root lacks it, but the child's path lists.
    const atRoot = await handlers()["files.list"](inSnapshot("", OTHER), { signal });
    expect(atRoot.notInSnapshot).toBe(true);
    expect(await collect(atRoot)).toEqual([]);
    const atData = await handlers()["files.list"](inSnapshot("data", OTHER), { signal });
    expect(atData.notInSnapshot).toBe(false);
    expect((await collect(atData)).map((entry) => entry.name)).toContain("old.txt");
  });

  it("refuses a snapshot that only a dataset outside the scope has", async () => {
    const { handlers } = fixture();
    // The fixture's snapshot is on the root alone.
    const failure = await failureOf(handlers()["files.list"](inSnapshot("", SNAPSHOT, `${POOL}/data`), { signal }));
    expect(failure.code).toBe("NotFound");
  });
});
