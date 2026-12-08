import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RsyncRequest, RsyncRun } from "@notlost/host";
import { CommandNotFound } from "@notlost/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { HelperFailure } from "../failure.ts";
import { controllableRun } from "../testing/controllableRun.ts";
import { createTestHost, readOnlyRefusal, reopenReadOnly, type TestHost } from "../testing/context.ts";
import type { CallContext, ManagedRun, RunEvent } from "../types.ts";
import { rsyncHandlers } from "./rsync.ts";

const MOUNT_ID = "8b3f2c7e-5d1a-4e6b-9c0d-1a2b3c4d5e6f";
const call = (): CallContext => ({ signal: new AbortController().signal });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

let tmpDir: string;
let host: TestHost;
let poolRoot: string;
let requests: RsyncRequest[];
let controls: ReturnType<typeof controllableRun>[];
let handlers: ReturnType<typeof rsyncHandlers>;

const baseArguments = {
  mountId: MOUNT_ID,
  sourceSubpath: "docs",
  pool: "tank",
  destinationPath: "data/backup",
  mirror: false,
  excludes: [] as string[],
  dryRun: false,
};

function addPool(name: string, datasets: { name: string; encrypted?: boolean }[] = [{ name: "data" }]): string {
  const guid = host.fakes.zfsHost.addPool({ name, imported: true, datasets });
  host.seedDisk({ poolName: name, poolGuid: guid });
  const root = join(poolRoot, name);
  mkdirSync(root, { recursive: true });
  for (const dataset of datasets) mkdirSync(join(root, dataset.name), { recursive: true });
  return guid;
}

/** The fake ZFS port reports `/pool/dataset`; point the mount points at the temp directory instead. */
function relocateMountpoints(): void {
  const original = host.fakes.fileSystem.listDatasets.bind(host.fakes.fileSystem);
  host.fakes.fileSystem.listDatasets = async (pool) =>
    (await original(pool)).map((dataset) => ({ ...dataset, mountpoint: join(poolRoot, dataset.name) }));
}

async function expectFailure(work: Promise<unknown>, code: string, message?: RegExp): Promise<void> {
  const error = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );
  const failure = error instanceof HelperFailure ? error : undefined;
  expect(failure).toBeInstanceOf(HelperFailure);
  expect(failure?.code).toBe(code);
  expect(failure?.message ?? "").toMatch(message ?? /(?:)/u);
}

const collect = async (run: ManagedRun, afterSeq = 0) => {
  const seen: RunEvent[] = [];
  for await (const event of run.events(afterSeq, new AbortController().signal)) seen.push(event);
  return seen;
};

let realRsyncStart: (request: RsyncRequest) => RsyncRun;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "notlost-rsync-"));
  poolRoot = join(tmpDir, "pools");
  mkdirSync(poolRoot);
  host = createTestHost({ tmpDir, protectedPools: ["rpool"] });
  relocateMountpoints();
  addPool("tank", [{ name: "data" }, { name: "secret", encrypted: true }]);
  const mountPoint = join(host.mountRoot, MOUNT_ID);
  mkdirSync(join(mountPoint, "docs"), { recursive: true });
  writeFileSync(join(mountPoint, "docs", "keep.txt"), "kept");
  host.context.smbMounts.set(MOUNT_ID, mountPoint);
  host.fakes.smb.seedMount(mountPoint);
  requests = [];
  controls = [];
  realRsyncStart = host.fakes.rsync.start.bind(host.fakes.rsync);
  host.fakes.rsync.start = (request): RsyncRun => {
    requests.push(request);
    const control = controllableRun();
    controls.push(control);
    return control.run;
  };
  handlers = rsyncHandlers(host.context);
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("rsync.start", () => {
  it("starts a run with the resolved source and destination and streams events to a result", async () => {
    const run = await handlers["rsync.start"]({ ...baseArguments, mirror: true, dryRun: true }, call());
    expect(requests).toEqual([
      {
        source: join(host.mountRoot, MOUNT_ID, "docs"),
        destination: join(poolRoot, "tank", "data", "backup"),
        mirror: true,
        excludes: [],
        dryRun: true,
      },
    ]);
    controls[0]?.emit("a.txt");
    controls[0]?.finish();
    const result = await run.result;
    expect(result).toMatchObject({ exitCode: 0, cancelled: false, failure: null });
    expect((await collect(run)).map((entry) => entry.seq)).toEqual([1]);
  });

  it("works with the fake rsync port end to end", async () => {
    const fake = host.fakes.rsync;
    fake.start = realRsyncStart;
    const source = join(host.mountRoot, MOUNT_ID, "docs");
    fake.setTree(source, { "a.txt": 10 });
    const run = await handlers["rsync.start"](baseArguments, call());
    const result = await run.result;
    expect(result.stats).toEqual({ filesTransferred: 1, bytesTransferred: 10, filesDeleted: 0 });
    expect((await collect(run)).map((entry) => entry.event.type)).toEqual(["log", "progress"]);
  });

  it("starts from the mount root with an empty subpath and a dataset root with an empty destination", async () => {
    await handlers["rsync.start"]({ ...baseArguments, sourceSubpath: "", destinationPath: "" }, call());
    expect(requests[0]).toMatchObject({ source: join(host.mountRoot, MOUNT_ID), destination: join(poolRoot, "tank") });
  });

  it("passes excludes through literally, even when they look like options", async () => {
    const excludes = ["--delete-before", "-rf", "a b", "*.tmp; rm -rf /", "$(id)"];
    await handlers["rsync.start"]({ ...baseArguments, excludes }, call());
    expect(requests[0]?.excludes).toEqual(excludes);
  });

  it("refuses mirror on an empty source with source-empty, for a dry run too, and allows it without mirror", async () => {
    mkdirSync(join(host.mountRoot, MOUNT_ID, "empty"));
    const empty = { ...baseArguments, sourceSubpath: "empty" };
    for (const dryRun of [false, true]) {
      const error = await handlers["rsync.start"]({ ...empty, mirror: true, dryRun }, call()).catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(HelperFailure);
      expect(error).toMatchObject({ code: "NotAllowed", reason: "source-empty" });
    }
    expect(requests).toEqual([]);
    await handlers["rsync.start"]({ ...empty, mirror: false }, call());
    expect(requests).toHaveLength(1);
  });

  it("refuses a mount id the helper did not make", async () => {
    await expectFailure(
      handlers["rsync.start"]({ ...baseArguments, mountId: "11111111-2222-4333-8444-555555555555" }, call()),
      "NotAllowed",
      /mount the helper made/,
    );
    expect(requests).toEqual([]);
  });

  it("refuses a mount that is not live", async () => {
    await host.fakes.smb.unmount(join(host.mountRoot, MOUNT_ID));
    await expectFailure(handlers["rsync.start"](baseArguments, call()), "NotFound", /not mounted/);
  });

  it("refuses a missing source, a file and a link as the source", async () => {
    const mountPoint = join(host.mountRoot, MOUNT_ID);
    writeFileSync(join(mountPoint, "file.txt"), "x");
    symlinkSync(join(tmpDir), join(mountPoint, "escape"));
    await expectFailure(handlers["rsync.start"]({ ...baseArguments, sourceSubpath: "missing" }, call()), "NotFound");
    await expectFailure(handlers["rsync.start"]({ ...baseArguments, sourceSubpath: "file.txt" }, call()), "NotAllowed");
    await expectFailure(handlers["rsync.start"]({ ...baseArguments, sourceSubpath: "escape" }, call()), "NotAllowed");
    await expectFailure(handlers["rsync.start"]({ ...baseArguments, sourceSubpath: "escape/pools" }, call()), "NotAllowed");
  });

  it("refuses a system pool, an unknown pool and a pool that is not a known disk's", async () => {
    host.fakes.zfsHost.addPool({ name: "rpool", imported: true });
    host.fakes.zfsHost.addPool({ name: "stranger", imported: true });
    await expectFailure(handlers["rsync.start"]({ ...baseArguments, pool: "rpool" }, call()), "NotAllowed", /system pool/);
    await expectFailure(handlers["rsync.start"]({ ...baseArguments, pool: "stranger" }, call()), "NotAllowed");
    await expectFailure(handlers["rsync.start"]({ ...baseArguments, pool: "nothing" }, call()), "NotFound");
  });

  it("refuses a destination outside any mounted dataset", async () => {
    host.fakes.zfsHost.addPool({ name: "off", imported: true, datasets: [{ name: "data", canMount: "off" }] });
    host.seedDisk({ poolName: "off", poolGuid: "off-guid" });
    const original = host.fakes.fileSystem.listDatasets.bind(host.fakes.fileSystem);
    host.fakes.fileSystem.listDatasets = async (pool) =>
      pool === "tank" ? (await original(pool)).map((dataset) => ({ ...dataset, mountpoint: null })) : original(pool);
    await expectFailure(handlers["rsync.start"](baseArguments, call()), "NotAllowed", /not inside a mounted dataset/);
  });

  it("refuses a destination in a dataset that is not mounted", async () => {
    const original = host.fakes.fileSystem.listDatasets.bind(host.fakes.fileSystem);
    host.fakes.fileSystem.listDatasets = async (pool) =>
      (await original(pool)).map((dataset) => (dataset.name === "tank/data" ? { ...dataset, mounted: false } : dataset));
    await expectFailure(handlers["rsync.start"](baseArguments, call()), "NotAllowed", /not inside a mounted dataset/);
  });

  it("refuses an encrypted dataset as locked", async () => {
    await expectFailure(handlers["rsync.start"]({ ...baseArguments, destinationPath: "secret/x" }, call()), "NotAllowed", /locked/);
    expect(host.context.poolUse.isUsed("tank")).toBe(false);
  });

  it("refuses a destination that leaves the dataset through a link", async () => {
    const outside = join(tmpDir, "outside");
    mkdirSync(outside);
    symlinkSync(outside, join(poolRoot, "tank", "data", "link"));
    symlinkSync(join(tmpDir, "nowhere"), join(poolRoot, "tank", "data", "dangling"));
    await expectFailure(handlers["rsync.start"]({ ...baseArguments, destinationPath: "data/link" }, call()), "NotAllowed", /link/);
    await expectFailure(
      handlers["rsync.start"]({ ...baseArguments, destinationPath: "data/link/new/deeper" }, call()),
      "NotAllowed",
      /link/,
    );
    await expectFailure(handlers["rsync.start"]({ ...baseArguments, destinationPath: "data/dangling/x" }, call()), "NotAllowed", /link/);
  });

  it("allows a link that stays inside the dataset", async () => {
    mkdirSync(join(poolRoot, "tank", "data", "real"));
    symlinkSync(join(poolRoot, "tank", "data", "real"), join(poolRoot, "tank", "data", "alias"));
    await handlers["rsync.start"]({ ...baseArguments, destinationPath: "data/alias/new" }, call());
    expect(requests).toHaveLength(1);
  });

  it("allows one run per pool and a run on another pool", async () => {
    addPool("other");
    await handlers["rsync.start"](baseArguments, call());
    await expectFailure(handlers["rsync.start"](baseArguments, call()), "Busy");
    await handlers["rsync.start"]({ ...baseArguments, pool: "other", destinationPath: "data/x" }, call());
    expect(requests).toHaveLength(2);
  });

  it("lets only one of two simultaneous starts on a pool through", async () => {
    const results = await Promise.allSettled([
      handlers["rsync.start"](baseArguments, call()),
      handlers["rsync.start"](baseArguments, call()),
    ]);
    expect(results.map((entry) => entry.status).toSorted()).toEqual(["fulfilled", "rejected"]);
    expect(requests).toHaveLength(1);
  });

  it("allows a run while a file stream uses the pool", async () => {
    const endFiles = host.context.poolUse.begin("tank", "files");
    await handlers["rsync.start"](baseArguments, call());
    expect(host.context.poolUse.usedBy("tank").toSorted()).toEqual(["files", "rsync"]);
    endFiles();
  });

  it("holds the pool in use until the run ends, so an export is refused then allowed", async () => {
    const run = await handlers["rsync.start"](baseArguments, call());
    expect(host.context.poolUse.usedBy("tank")).toContain("rsync");
    controls[0]?.finish();
    await run.result;
    expect(host.context.poolUse.isUsed("tank")).toBe(false);
    await handlers["rsync.start"](baseArguments, call());
  });

  it("releases the pool when the port throws on start, and when the run fails", async () => {
    host.fakes.rsync.start = () => {
      throw new Error("boom");
    };
    await expect(handlers["rsync.start"](baseArguments, call())).rejects.toThrow("boom");
    expect(host.context.poolUse.isUsed("tank")).toBe(false);
    expect(host.context.locks.isHeld(`pool:${(await host.fakes.fileSystem.listImportedPools())[0]?.guid}`)).toBe(false);
  });

  it("records a missing rsync as a finished run with a failure and frees the pool", async () => {
    const run = await handlers["rsync.start"](baseArguments, call());
    controls[0]?.fail(new CommandNotFound("rsync"));
    const result = await run.result;
    expect(result).toMatchObject({ exitCode: null, stats: null, failure: { code: "CommandFailed" } });
    expect(host.context.poolUse.isUsed("tank")).toBe(false);
  });
});

describe("rsync.attach, rsync.cancel and rsync.list", () => {
  it("replays from afterSeq with no gap or duplicate across two connections", async () => {
    const run = await handlers["rsync.start"](baseArguments, call());
    for (const name of ["a", "b", "c", "d"]) controls[0]?.emit(name);
    await tick();
    const first = new AbortController();
    const firstSeen: number[] = [];
    const attached = await handlers["rsync.attach"]({ handle: run.handle }, call());
    for await (const event of attached.events(0, first.signal)) {
      firstSeen.push(event.seq);
      if (firstSeen.length === 2) first.abort();
    }
    const again = await handlers["rsync.attach"]({ handle: run.handle, afterSeq: 2 }, call());
    const second = (async () => {
      const seen: number[] = [];
      for await (const event of again.events(2, new AbortController().signal)) seen.push(event.seq);
      return seen;
    })();
    controls[0]?.emit("e");
    await tick();
    controls[0]?.emit("f");
    controls[0]?.finish();
    expect([...firstSeen, ...(await second)]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("cancels from another connection, and cancelling again is harmless", async () => {
    const run = await handlers["rsync.start"](baseArguments, call());
    expect(await handlers["rsync.cancel"]({ handle: run.handle }, call())).toEqual({});
    expect(await run.result).toMatchObject({ cancelled: true });
    expect(controls[0]?.cancelCalls()).toBe(1);
    expect(await handlers["rsync.cancel"]({ handle: run.handle }, call())).toEqual({});
    expect(controls[0]?.cancelCalls()).toBe(1);
    await expectFailure(handlers["rsync.cancel"]({ handle: "00000000-0000-4000-8000-000000000000" }, call()), "NotFound");
  });

  it("keeps the result after the run ends for list, attach and event replay", async () => {
    const run = await handlers["rsync.start"](baseArguments, call());
    controls[0]?.emit("a");
    controls[0]?.finish({ exitCode: 23 });
    await run.result;
    const { runs } = await handlers["rsync.list"]({}, call());
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      handle: run.handle,
      pool: "tank",
      destinationPath: "data/backup",
      dryRun: false,
      state: "finished",
      lastSeq: 1,
      result: { exitCode: 23, cancelled: false, failure: null },
    });
    const attached = await handlers["rsync.attach"]({ handle: run.handle }, call());
    expect(await attached.result).toMatchObject({ exitCode: 23 });
    expect(await collect(attached)).toHaveLength(1);
  });

  it("answers NotFound for an unknown handle on attach", async () => {
    await expectFailure(handlers["rsync.attach"]({ handle: "00000000-0000-4000-8000-000000000000" }, call()), "NotFound");
  });

  it("cancelAll stops every running run", async () => {
    addPool("other");
    await handlers["rsync.start"](baseArguments, call());
    await handlers["rsync.start"]({ ...baseArguments, pool: "other", destinationPath: "data/x" }, call());
    expect(host.context.runs.activeCount()).toBe(2);
    host.context.runs.cancelAll();
    await tick();
    expect(host.context.runs.activeCount()).toBe(0);
    expect(controls.map((control) => control.cancelCalls())).toEqual([1, 1]);
  });
});

describe("rsync.start to a pool imported read-only", () => {
  it("refuses it (pool-read-only), starting no rsync", async () => {
    await reopenReadOnly(host.fakes, "tank");
    await expect(handlers["rsync.start"](baseArguments, call())).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(handlers["rsync.start"]({ ...baseArguments, dryRun: true }, call())).rejects.toMatchObject(readOnlyRefusal("tank"));
    expect(requests).toEqual([]);
  });
});
