import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperOperations, MEBIBYTE } from "@notlost/contracts";
import { CommandFailed, ZfsOperationFailed } from "@notlost/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIRMATION_LIFETIME_MS } from "../confirmations.ts";
import { readOnlyRefusal, reopenReadOnly } from "../testing/context.ts";
import { createDatasetHost, refusalOf, TANK_GUID, type DatasetHost, type DatasetHostOptions } from "../testing/datasetHost.ts";
import { confirmationHandlers } from "./confirmation.ts";
import { datasetHandlers } from "./dataset.ts";
import { zvolHandlers } from "./zvol.ts";

const call = { signal: new AbortController().signal };
const DISK = "tank/disk";
const EIGHT_MIB = 8 * MEBIBYTE;

let directory: string;
let setup: DatasetHost;

/** The dataset host, with the thin zvol `tank/disk` of 8 MiB besides `tank/data/vm`. */
function build(options: DatasetHostOptions = {}): void {
  setup = createDatasetHost(directory, options);
  setup.host.fakes.zfsHost.addDataset("tank", { name: "disk", type: "zvol", sizeBytes: EIGHT_MIB, sparse: true });
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-zvol-"));
  build();
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

const handlers = () => zvolHandlers(setup.host.context);
const fakes = () => setup.host.fakes;

async function listed(name: string) {
  return (await fakes().fileSystem.listDatasets("tank")).find((dataset) => dataset.name === name);
}

const create = (zvol: string, sizeBytes = EIGHT_MIB, sparse = false) => handlers()["zvol.create"]({ zvol, sizeBytes, sparse }, call);

const issueDestroy = (target: string) =>
  confirmationHandlers(setup.host.context)["confirmation.issue"]({ operation: "zvol.destroy", target }, call);
const issueResize = (target: string, sizeBytes: number) =>
  confirmationHandlers(setup.host.context)["confirmation.issue"]({ operation: "zvol.resize", target, sizeBytes }, call);

async function confirmedDestroy(target: string, typed?: string) {
  const issued = await issueDestroy(target);
  return { id: issued.confirmationId, typed: typed ?? issued.phrase };
}

async function confirmedResize(target: string, sizeBytes: number, typed?: string) {
  const issued = await issueResize(target, sizeBytes);
  return { id: issued.confirmationId, typed: typed ?? issued.phrase };
}

function resize(zvol: string, sizeBytes: number, confirmation?: { id: string; typed: string }) {
  return handlers()["zvol.resize"](confirmation === undefined ? { zvol, sizeBytes } : { zvol, sizeBytes, confirmation }, call);
}

function destroy(zvol: string, confirmation?: { id: string; typed: string }) {
  return handlers()["zvol.destroy"](confirmation === undefined ? { zvol } : { zvol, confirmation }, call);
}

function journalLines(operation: string) {
  return setup.host.logger.lines.filter((entry) => entry.fields["operation"] === operation);
}

/** `tank/disk`'s device `zd0`, with the partition `zd0p1`. */
const diskDevice = (device: { holders?: string[]; partitionHolders?: string[] } = {}) => ({
  zvols: [
    {
      zvol: DISK,
      device: {
        name: "zd0",
        majorMinor: "230:0",
        holders: device.holders ?? [],
        partitions: [{ name: "zd0p1", majorMinor: "230:1", holders: device.partitionHolders ?? [] }],
      },
    },
  ],
});

describe("zvol.create", () => {
  it("creates a thick zvol inside a filesystem", async () => {
    const result = await create("tank/data/new");
    expect(helperOperations["zvol.create"].result.safeParse(result).success).toBe(true);
    expect(await listed("tank/data/new")).toMatchObject({ type: "zvol", sizeBytes: EIGHT_MIB, sparse: false });
  });

  it("creates a thin zvol, even larger than the pool's free space", async () => {
    await create("tank/thin", 4096 * MEBIBYTE, true);
    expect(await listed("tank/thin")).toMatchObject({ type: "zvol", sizeBytes: 4096 * MEBIBYTE, sparse: true });
  });

  it("allows a pool in use", async () => {
    setup.host.context.poolUse.begin("tank", "rsync");
    expect(await refusalOf(create("tank/new"))).toBe("none");
  });

  it("refuses a system pool", async () => {
    build({ protectedPools: ["tank"] });
    expect(await refusalOf(create("tank/new"))).toBe("NotAllowed");
  });

  it("refuses a pool that isn't a known disk's, or isn't imported", async () => {
    fakes().zfsHost.addPool({ name: "stranger", guid: "999", imported: true });
    expect(await refusalOf(create("stranger/new"))).toBe("NotAllowed");
    expect(await refusalOf(create("ghost/new"))).toBe("NotFound");
  });

  it("refuses a pool's name alone", async () => {
    expect(await refusalOf(create("tank"))).toBe("InvalidArguments");
  });

  it("refuses a name taken by a dataset or a zvol", async () => {
    expect(await refusalOf(create("tank/data"))).toBe("NotAllowed/name-taken");
    expect(await refusalOf(create(DISK))).toBe("NotAllowed/name-taken");
  });

  it("refuses a missing parent, and a zvol as the parent", async () => {
    expect(await refusalOf(create("tank/missing/new"))).toBe("NotFound");
    expect(await refusalOf(create("tank/disk/new"))).toBe("NotFound");
  });

  it("refuses a size of 0, or one that isn't a whole MiB", async () => {
    expect(await refusalOf(create("tank/new", 0))).toBe("NotAllowed/invalid-size");
    expect(await refusalOf(create("tank/new", MEBIBYTE + 512))).toBe("NotAllowed/invalid-size");
    expect(await listed("tank/new")).toBeUndefined();
  });

  it("fails with the host's message when a thick zvol doesn't fit", async () => {
    await expect(create("tank/big", 4096 * MEBIBYTE)).rejects.toThrow("out of space");
    expect(await refusalOf(create("tank/big", 4096 * MEBIBYTE))).toBe("CommandFailed");
  });
});

describe("zvol.resize", () => {
  it("grows without a confirmation, ignoring one sent, and journals nothing as confirmed", async () => {
    const result = await resize(DISK, 2 * EIGHT_MIB);
    expect(helperOperations["zvol.resize"].result.safeParse(result).success).toBe(true);
    expect(result).toEqual({ ok: true, message: null, sizeBytesBefore: EIGHT_MIB, sizeBytesAfter: 2 * EIGHT_MIB });
    expect(journalLines("zvol.resize")).toEqual([]);
    expect(await refusalOf(resize(DISK, 3 * EIGHT_MIB, { id: crypto.randomUUID(), typed: DISK }))).toBe("none");
    expect((await listed(DISK))?.sizeBytes).toBe(3 * EIGHT_MIB);
  });

  it("refuses the size it has already", async () => {
    expect(await refusalOf(resize(DISK, EIGHT_MIB))).toBe("NotAllowed/same-size");
  });

  it("refuses a size of 0, or one that isn't a whole MiB", async () => {
    expect(await refusalOf(resize(DISK, 0))).toBe("NotAllowed/invalid-size");
    expect(await refusalOf(resize(DISK, EIGHT_MIB + 1))).toBe("NotAllowed/invalid-size");
  });

  it("shrinks with a confirmation, journalling its id and never the typed text", async () => {
    const confirmation = await confirmedResize(DISK, MEBIBYTE);
    const result = await resize(DISK, MEBIBYTE, confirmation);
    expect(result).toEqual({ ok: true, message: null, sizeBytesBefore: EIGHT_MIB, sizeBytesAfter: MEBIBYTE });
    expect((await listed(DISK))?.sizeBytes).toBe(MEBIBYTE);
    expect(journalLines("zvol.resize").map((entry) => entry.fields)).toEqual([
      { operation: "zvol.resize", target: DISK, identity: `${TANK_GUID}/${DISK}`, confirmationId: confirmation.id, outcome: "ok" },
    ]);
    expect(JSON.stringify(journalLines("zvol.resize"))).not.toContain(`"typed"`);
  });

  it("answers a host failure after the command as ok: false, and journals it", async () => {
    const confirmation = await confirmedResize(DISK, MEBIBYTE);
    fakes().fileSystem.failures.failNext(
      "resizeZvol",
      new ZfsOperationFailed("unknown", "cannot set property for 'tank/disk': volume is busy"),
    );
    const result = await resize(DISK, MEBIBYTE, confirmation);
    expect(helperOperations["zvol.resize"].result.safeParse(result).success).toBe(true);
    expect(result).toEqual({
      ok: false,
      message: expect.stringContaining("volume is busy"),
      sizeBytesBefore: EIGHT_MIB,
      sizeBytesAfter: EIGHT_MIB,
    });
    expect(journalLines("zvol.resize")[0]?.fields).toMatchObject({ confirmationId: confirmation.id, outcome: "failed" });
    fakes().fileSystem.failures.failNext("resizeZvol", new CommandFailed(["zfs", "set"], 1, "out of space"));
    expect((await resize(DISK, 2 * EIGHT_MIB)).ok).toBe(false);
  });

  describe("refuses before any host command", () => {
    it("a shrink without a confirmation", async () => {
      expect(await refusalOf(resize(DISK, MEBIBYTE))).toBe("NotAllowed/confirmation-required");
      expect((await listed(DISK))?.sizeBytes).toBe(EIGHT_MIB);
    });

    it("a shrink with the wrong typed text, or one issued for another target or size", async () => {
      const { id } = await confirmedResize(DISK, MEBIBYTE);
      expect(await refusalOf(resize(DISK, MEBIBYTE, { id, typed: "tank/Disk" }))).toBe("NotAllowed/confirmation-mismatch");
      const destroying = await confirmedDestroy(DISK);
      expect(await refusalOf(resize(DISK, MEBIBYTE, destroying))).toBe("NotAllowed/confirmation-mismatch");
      const other = await confirmedResize(DISK, 2 * MEBIBYTE);
      expect(await refusalOf(resize(DISK, MEBIBYTE, other))).toBe("NotAllowed/confirmation-stale");
      expect((await listed(DISK))?.sizeBytes).toBe(EIGHT_MIB);
    });

    it("a shrink with an expired confirmation", async () => {
      const late = await confirmedResize(DISK, MEBIBYTE);
      setup.advance(CONFIRMATION_LIFETIME_MS);
      expect(await refusalOf(resize(DISK, MEBIBYTE, late))).toBe("NotAllowed/confirmation-expired");
    });

    it("a shrink with a stale confirmation: the zvol was grown since it was issued", async () => {
      const confirmation = await confirmedResize(DISK, MEBIBYTE);
      await resize(DISK, 2 * EIGHT_MIB);
      expect(await refusalOf(resize(DISK, MEBIBYTE, confirmation))).toBe("NotAllowed/confirmation-stale");
      expect((await listed(DISK))?.sizeBytes).toBe(2 * EIGHT_MIB);
    });

    it("a refused shrink journalled with its confirmation id and reason, but not the typed text", async () => {
      const { id } = await confirmedResize(DISK, MEBIBYTE);
      await refusalOf(resize(DISK, MEBIBYTE, { id, typed: "secret-looking typo" }));
      expect(journalLines("zvol.resize")[0]?.fields).toMatchObject({
        confirmationId: id,
        outcome: "refused",
        code: "NotAllowed",
        reason: "confirmation-mismatch",
      });
      expect(JSON.stringify(setup.host.logger.lines)).not.toContain("secret-looking typo");
    });

    it("a filesystem", async () => {
      expect(await refusalOf(resize("tank/data", EIGHT_MIB))).toBe("NotAllowed/not-a-zvol");
    });

    it("a system pool, an unknown pool and an unlisted zvol", async () => {
      fakes().zfsHost.addPool({ name: "stranger", guid: "999", imported: true, datasets: [{ name: "vm", type: "zvol" }] });
      expect(await refusalOf(resize("stranger/vm", EIGHT_MIB))).toBe("NotAllowed");
      expect(await refusalOf(resize("tank/ghost", EIGHT_MIB))).toBe("NotFound");
      build({ protectedPools: ["tank"] });
      expect(await refusalOf(resize(DISK, 2 * EIGHT_MIB))).toBe("NotAllowed");
    });

    it("while the pool is in use", async () => {
      setup.host.context.poolUse.begin("tank", "files");
      expect(await refusalOf(resize(DISK, 2 * EIGHT_MIB))).toBe("Busy");
    });

    it("with holders on the zvol, holders on a partition, or a partition mounted", async () => {
      build({ tree: diskDevice({ holders: ["dm-0"] }) });
      expect(await refusalOf(resize(DISK, 2 * EIGHT_MIB))).toBe("NotAllowed/target-in-use");
      build({ tree: diskDevice({ partitionHolders: ["dm-1"] }) });
      expect(await refusalOf(resize(DISK, 2 * EIGHT_MIB))).toBe("NotAllowed/target-in-use");
      build({ tree: { ...diskDevice(), mounts: [{ majorMinor: "230:1", mountPoint: "/mnt/vm", source: "/dev/zd0p1" }] } });
      expect(await refusalOf(resize(DISK, 2 * EIGHT_MIB))).toBe("NotAllowed/target-in-use");
      expect((await listed(DISK))?.sizeBytes).toBe(EIGHT_MIB);
    });

    it("allows the zvol's device with nothing using it", async () => {
      build({ tree: diskDevice() });
      expect(await refusalOf(resize(DISK, 2 * EIGHT_MIB))).toBe("none");
    });
  });
});

describe("zvol.destroy", () => {
  it("destroys the zvol and its snapshots, answering what went", async () => {
    fakes().zfsHost.addSnapshot({ dataset: DISK, name: "s1", usedBytes: 5 });
    const result = await destroy(DISK, await confirmedDestroy(DISK));
    expect(helperOperations["zvol.destroy"].result.safeParse(result).success).toBe(true);
    expect(result).toMatchObject({ ok: true, message: null, goes: { datasets: [], zvols: [DISK], snapshots: [`${DISK}@s1`] } });
    expect(await listed(DISK)).toBeUndefined();
  });

  it("journals the confirmation id and the identity, never the typed text", async () => {
    const confirmation = await confirmedDestroy(DISK);
    await destroy(DISK, confirmation);
    expect(journalLines("zvol.destroy").map((entry) => entry.fields)).toEqual([
      { operation: "zvol.destroy", target: DISK, identity: `${TANK_GUID}/${DISK}`, confirmationId: confirmation.id, outcome: "ok" },
    ]);
    expect(JSON.stringify(journalLines("zvol.destroy"))).not.toContain(`"typed"`);
  });

  it("answers a host failure as ok: false, after the command ran", async () => {
    fakes().zfsHost.addSnapshot({ dataset: DISK, name: "kept", holds: ["notlost"] });
    const confirmation = await confirmedDestroy(DISK);
    const result = await destroy(DISK, confirmation);
    expect(result.ok).toBe(false);
    expect(result.goes.zvols).toEqual([DISK]);
    expect(journalLines("zvol.destroy")[0]?.fields).toMatchObject({ confirmationId: confirmation.id, outcome: "failed" });
    expect(await listed(DISK)).toBeDefined();
  });

  describe("refuses before any host command", () => {
    it("without a confirmation, or with an unknown one", async () => {
      expect(await refusalOf(destroy(DISK))).toBe("NotAllowed/confirmation-required");
      expect(await refusalOf(destroy(DISK, { id: crypto.randomUUID(), typed: DISK }))).toBe("NotAllowed/confirmation-required");
      expect(await listed(DISK)).toBeDefined();
    });

    it("with the wrong typed text, or one issued for another target", async () => {
      const { id } = await confirmedDestroy(DISK);
      expect(await refusalOf(destroy(DISK, { id, typed: "tank/Disk" }))).toBe("NotAllowed/confirmation-mismatch");
      const other = await confirmedDestroy("tank/data/vm");
      expect(await refusalOf(destroy(DISK, { id: other.id, typed: DISK }))).toBe("NotAllowed/confirmation-mismatch");
      expect(await listed(DISK)).toBeDefined();
    });

    it("with an expired confirmation", async () => {
      const late = await confirmedDestroy(DISK);
      setup.advance(CONFIRMATION_LIFETIME_MS);
      expect(await refusalOf(destroy(DISK, late))).toBe("NotAllowed/confirmation-expired");
    });

    it("with a stale confirmation: a snapshot appeared since it was issued", async () => {
      const confirmation = await confirmedDestroy(DISK);
      fakes().zfsHost.addSnapshot({ dataset: DISK, name: "new" });
      expect(await refusalOf(destroy(DISK, confirmation))).toBe("NotAllowed/confirmation-stale");
      expect(await listed(DISK)).toBeDefined();
    });

    it("a filesystem", async () => {
      expect(await refusalOf(destroy("tank/other", { id: crypto.randomUUID(), typed: "tank/other" }))).toBe("NotAllowed/not-a-zvol");
    });

    it("a system pool, an unknown pool and an unlisted zvol", async () => {
      fakes().zfsHost.addPool({ name: "stranger", guid: "999", imported: true, datasets: [{ name: "vm", type: "zvol" }] });
      expect(await refusalOf(destroy("stranger/vm", { id: crypto.randomUUID(), typed: "stranger/vm" }))).toBe("NotAllowed");
      expect(await refusalOf(destroy("tank/ghost", { id: crypto.randomUUID(), typed: "tank/ghost" }))).toBe("NotFound");
      build({ protectedPools: ["tank"] });
      expect(await refusalOf(destroy(DISK, { id: crypto.randomUUID(), typed: DISK }))).toBe("NotAllowed");
    });

    it("while the pool is in use", async () => {
      const confirmation = await confirmedDestroy(DISK);
      setup.host.context.poolUse.begin("tank", "files");
      expect(await refusalOf(destroy(DISK, confirmation))).toBe("Busy");
    });

    it("with holders on the zvol, holders on a partition, or a partition mounted", async () => {
      const unknown = () => ({ id: crypto.randomUUID(), typed: DISK });
      build({ tree: diskDevice({ holders: ["dm-0"] }) });
      expect(await refusalOf(destroy(DISK, unknown()))).toBe("NotAllowed/target-in-use");
      build({ tree: diskDevice({ partitionHolders: ["dm-1"] }) });
      expect(await refusalOf(destroy(DISK, unknown()))).toBe("NotAllowed/target-in-use");
      build({ tree: { ...diskDevice(), mounts: [{ majorMinor: "230:1", mountPoint: "/mnt/vm", source: "/dev/zd0p1" }] } });
      expect(await refusalOf(destroy(DISK, unknown()))).toBe("NotAllowed/target-in-use");
      expect(await listed(DISK)).toBeDefined();
    });
  });

  it("is refused by dataset.destroy, which takes filesystems only", async () => {
    const dataset = datasetHandlers(setup.host.context)["dataset.destroy"];
    expect(await refusalOf(dataset({ dataset: DISK, confirmation: { id: crypto.randomUUID(), typed: DISK } }, call))).toBe(
      "InvalidArguments",
    );
    expect(await listed(DISK)).toBeDefined();
  });
});

describe("a pool imported read-only", () => {
  beforeEach(() => reopenReadOnly(fakes(), "tank"));

  it("refuses a create, a grow, a shrink and a destroy (pool-read-only), changing nothing", async () => {
    await expect(create("tank/new")).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(resize(DISK, 2 * EIGHT_MIB)).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(issueResize(DISK, MEBIBYTE)).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(resize(DISK, MEBIBYTE, { id: crypto.randomUUID(), typed: DISK })).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(issueDestroy(DISK)).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(destroy(DISK, { id: crypto.randomUUID(), typed: DISK })).rejects.toMatchObject(readOnlyRefusal("tank"));
    expect(await listed("tank/new")).toBeUndefined();
    expect(await listed(DISK)).toMatchObject({ sizeBytes: EIGHT_MIB });
  });
});
