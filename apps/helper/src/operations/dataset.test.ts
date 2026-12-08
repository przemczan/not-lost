import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { helperOperations } from "@notlost/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIRMATION_LIFETIME_MS } from "../confirmations.ts";
import { readOnlyRefusal, reopenReadOnly } from "../testing/context.ts";
import { createDatasetHost, refusalOf, TANK_GUID, type DatasetHost, type DatasetHostOptions } from "../testing/datasetHost.ts";
import { confirmationHandlers } from "./confirmation.ts";
import { datasetHandlers } from "./dataset.ts";

const call = { signal: new AbortController().signal };

let directory: string;
let setup: DatasetHost;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-dataset-"));
  setup = createDatasetHost(directory);
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function rebuild(options: DatasetHostOptions): void {
  setup = createDatasetHost(directory, options);
}

const handlers = () => datasetHandlers(setup.host.context);
const fakes = () => setup.host.fakes;

async function datasetNames(): Promise<string[]> {
  return (await fakes().fileSystem.listDatasets("tank")).map((dataset) => dataset.name);
}

async function issue(target: string) {
  return confirmationHandlers(setup.host.context)["confirmation.issue"]({ operation: "dataset.destroy", target }, call);
}

/** Issues a confirmation for the target and types its phrase. */
async function confirmed(target: string, typed?: string) {
  const issued = await issue(target);
  return { id: issued.confirmationId, typed: typed ?? issued.phrase };
}

function destroy(dataset: string, confirmation?: { id: string; typed: string }) {
  return handlers()["dataset.destroy"](confirmation === undefined ? { dataset } : { dataset, confirmation }, call);
}

describe("dataset.create", () => {
  it("creates a filesystem below a known filesystem", async () => {
    const result = await handlers()["dataset.create"]({ dataset: "tank/data/photos" }, call);
    expect(helperOperations["dataset.create"].result.safeParse(result).success).toBe(true);
    expect(await datasetNames()).toContain("tank/data/photos");
  });

  it("allows an empty folder where it mounts, and a pool in use", async () => {
    mkdirSync(join(setup.root, "tank/data/photos"), { recursive: true });
    setup.host.context.poolUse.begin("tank", "rsync");
    expect(await refusalOf(handlers()["dataset.create"]({ dataset: "tank/data/photos" }, call))).toBe("none");
  });

  it("refuses a system pool", async () => {
    rebuild({ protectedPools: ["tank"] });
    expect(await refusalOf(handlers()["dataset.create"]({ dataset: "tank/new" }, call))).toBe("NotAllowed");
  });

  it("refuses a pool that isn't a known disk's, or isn't imported", async () => {
    fakes().zfsHost.addPool({ name: "stranger", guid: "999", imported: true });
    expect(await refusalOf(handlers()["dataset.create"]({ dataset: "stranger/new" }, call))).toBe("NotAllowed");
    expect(await refusalOf(handlers()["dataset.create"]({ dataset: "ghost/new" }, call))).toBe("NotFound");
  });

  it("refuses a pool's name alone", async () => {
    expect(await refusalOf(handlers()["dataset.create"]({ dataset: "tank" }, call))).toBe("InvalidArguments");
  });

  it("refuses a name taken by a dataset or a zvol", async () => {
    expect(await refusalOf(handlers()["dataset.create"]({ dataset: "tank/data" }, call))).toBe("NotAllowed/name-taken");
    expect(await refusalOf(handlers()["dataset.create"]({ dataset: "tank/data/vm" }, call))).toBe("NotAllowed/name-taken");
  });

  it("refuses a missing parent, and a zvol as the parent", async () => {
    expect(await refusalOf(handlers()["dataset.create"]({ dataset: "tank/missing/new" }, call))).toBe("NotFound");
    expect(await refusalOf(handlers()["dataset.create"]({ dataset: "tank/data/vm/new" }, call))).toBe("NotFound");
  });

  it("refuses a folder with files where it would mount, naming it", async () => {
    const folder = join(setup.root, "tank/data/photos");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "a.jpg"), "x");
    await expect(handlers()["dataset.create"]({ dataset: "tank/data/photos" }, call)).rejects.toMatchObject({
      code: "NotAllowed",
      reason: "folder-not-empty",
      message: `A folder with files is already there: ${folder}`,
    });
    expect(await datasetNames()).not.toContain("tank/data/photos");
  });

  it("refuses a mount point where it would mount", async () => {
    rebuild({ tree: (root) => ({ mounts: [{ majorMinor: "8:17", mountPoint: join(root, "tank/data/photos"), source: "/dev/sdb1" }] }) });
    expect(await refusalOf(handlers()["dataset.create"]({ dataset: "tank/data/photos" }, call))).toBe("NotAllowed/target-in-use");
  });
});

describe("dataset.rename", () => {
  it("renames inside the pool", async () => {
    const result = await handlers()["dataset.rename"]({ dataset: "tank/data/child", newName: "tank/other/moved" }, call);
    expect(helperOperations["dataset.rename"].result.safeParse(result).success).toBe(true);
    expect(await datasetNames()).toEqual(expect.arrayContaining(["tank/other/moved"]));
    expect(await datasetNames()).not.toContain("tank/data/child");
  });

  it("refuses a system pool, an unknown pool and an unlisted dataset", async () => {
    fakes().zfsHost.addPool({ name: "stranger", guid: "999", imported: true, datasets: [{ name: "a" }] });
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "stranger/a", newName: "stranger/b" }, call))).toBe("NotAllowed");
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/ghost", newName: "tank/b" }, call))).toBe("NotFound");
    rebuild({ protectedPools: ["tank"] });
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/data", newName: "tank/b" }, call))).toBe("NotAllowed");
  });

  it("refuses the root dataset", async () => {
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank", newName: "tank/b" }, call))).toBe("NotAllowed/root-dataset");
  });

  it("renames a zvol, checking no folder, as it mounts nowhere", async () => {
    // A folder with files where a filesystem of the new name would mount doesn't matter to a zvol.
    const folder = join(setup.root, "tank/other/vm");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "a.txt"), "x");
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/data/vm", newName: "tank/other/vm" }, call))).toBe("none");
    expect(await datasetNames()).toContain("tank/other/vm");
    expect(await datasetNames()).not.toContain("tank/data/vm");
  });

  it("refuses a zvol with holders, and a new parent that is a zvol", async () => {
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/other", newName: "tank/data/vm/x" }, call))).toBe("NotFound");
    rebuild({ tree: { zvols: [{ zvol: "tank/data/vm", device: { name: "zd0", majorMinor: "230:0", holders: ["dm-0"] } }] } });
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/data/vm", newName: "tank/data/vm2" }, call))).toBe(
      "NotAllowed/target-in-use",
    );
    expect(await datasetNames()).toContain("tank/data/vm");
  });

  it("is Busy while the pool is in use", async () => {
    setup.host.context.poolUse.begin("tank", "rsync");
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/data", newName: "tank/b" }, call))).toBe("Busy");
  });

  it("refuses a dataset below it mounted elsewhere", async () => {
    rebuild({ tree: { mounts: [{ majorMinor: "0:50", mountPoint: "/srv/share", source: "tank/data/child", fileSystemType: "zfs" }] } });
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/data", newName: "tank/b" }, call))).toBe(
      "NotAllowed/target-in-use",
    );
  });

  it("refuses a zvol below it with holders", async () => {
    rebuild({ tree: { zvols: [{ zvol: "tank/data/vm", device: { name: "zd0", majorMinor: "230:0", holders: ["dm-0"] } }] } });
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/data", newName: "tank/b" }, call))).toBe(
      "NotAllowed/target-in-use",
    );
  });

  it("refuses a new name that is taken", async () => {
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/data", newName: "tank/other" }, call))).toBe(
      "NotAllowed/name-taken",
    );
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/other", newName: "tank" }, call))).toBe("NotAllowed/name-taken");
  });

  it("refuses a new name in another pool", async () => {
    fakes().zfsHost.addPool({ name: "backup", guid: "222", imported: true });
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/data", newName: "backup/data" }, call))).toBe("InvalidArguments");
  });

  it("refuses a new name below itself, and itself", async () => {
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/data", newName: "tank/data/inner" }, call))).toBe(
      "InvalidArguments",
    );
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/data", newName: "tank/data" }, call))).toBe("InvalidArguments");
  });

  it("refuses a new name whose parent is missing or a zvol", async () => {
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/other", newName: "tank/missing/x" }, call))).toBe("NotFound");
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/other", newName: "tank/data/vm/x" }, call))).toBe("NotFound");
  });

  it("refuses a folder with files where the new name would mount", async () => {
    const folder = join(setup.root, "tank/renamed");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "a.txt"), "x");
    await expect(handlers()["dataset.rename"]({ dataset: "tank/other", newName: "tank/renamed" }, call)).rejects.toMatchObject({
      reason: "folder-not-empty",
      message: `A folder with files is already there: ${folder}`,
    });
  });

  it("doesn't check the folder of a dataset whose mountpoint is its own, which stays where it is", async () => {
    fakes().zfsHost.addDataset("tank", { name: "fixed", mountpoint: "/srv/fixed" });
    const original = fakes().fileSystem.listDatasets.bind(fakes().fileSystem);
    // The relocation moves every mountpoint under the root; put this one back where it was set.
    fakes().fileSystem.listDatasets = async (pool) =>
      (await original(pool)).map((dataset) => (dataset.name === "tank/fixed" ? { ...dataset, mountpoint: "/srv/fixed" } : dataset));
    const folder = join(setup.root, "tank/renamed");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "a.txt"), "x");
    expect(await refusalOf(handlers()["dataset.rename"]({ dataset: "tank/fixed", newName: "tank/renamed" }, call))).toBe("none");
  });
});

describe("dataset.destroy", () => {
  it("destroys the dataset and everything below it, answering what went", async () => {
    const result = await destroy("tank/data", await confirmed("tank/data"));
    expect(helperOperations["dataset.destroy"].result.safeParse(result).success).toBe(true);
    expect(result).toEqual({
      ok: true,
      message: null,
      goes: { datasets: ["tank/data", "tank/data/child"], zvols: ["tank/data/vm"], snapshots: ["tank/data/child@s1"] },
      reclaimBytes: 180,
    });
    expect(await datasetNames()).toEqual(["tank", "tank/other"]);
  });

  it("takes the phrase with surrounding spaces", async () => {
    expect(await refusalOf(destroy("tank/data", await confirmed("tank/data", "  tank/data ")))).toBe("none");
  });

  it("journals the confirmation id and the identity, never the typed text", async () => {
    const confirmation = await confirmed("tank/data");
    await destroy("tank/data", confirmation);
    const line = setup.host.logger.lines.find((entry) => entry.fields["operation"] === "dataset.destroy");
    expect(line?.fields).toEqual({
      operation: "dataset.destroy",
      target: "tank/data",
      identity: `${TANK_GUID}/tank/data`,
      confirmationId: confirmation.id,
      outcome: "ok",
    });
    expect(JSON.stringify(setup.host.logger.lines.filter((entry) => entry.fields["operation"] === "dataset.destroy"))).not.toContain(
      `"typed"`,
    );
  });

  it("journals a refusal with its confirmation id and reason, but not the typed text", async () => {
    const { id } = await confirmed("tank/data");
    await refusalOf(destroy("tank/data", { id, typed: "secret-looking typo" }));
    const line = setup.host.logger.lines.find((entry) => entry.fields["operation"] === "dataset.destroy");
    expect(line?.fields).toMatchObject({ confirmationId: id, outcome: "refused", code: "NotAllowed", reason: "confirmation-mismatch" });
    expect(JSON.stringify(setup.host.logger.lines)).not.toContain("secret-looking typo");
  });

  it("answers a host failure as ok: false, after the command ran, and journals it", async () => {
    fakes().zfsHost.addSnapshot({ dataset: "tank/data", name: "kept", holds: ["notlost"] });
    const confirmation = await confirmed("tank/data");
    const result = await destroy("tank/data", confirmation);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("dataset is busy");
    expect(result.goes.datasets).toEqual(["tank/data", "tank/data/child"]);
    expect(helperOperations["dataset.destroy"].result.safeParse(result).success).toBe(true);
    const line = setup.host.logger.lines.find((entry) => entry.fields["operation"] === "dataset.destroy");
    expect(line?.fields).toMatchObject({ confirmationId: confirmation.id, outcome: "failed" });
    expect(await datasetNames()).toContain("tank/data");
  });

  describe("refuses before any host command", () => {
    it("without a confirmation, or with an unknown one", async () => {
      expect(await refusalOf(destroy("tank/data"))).toBe("NotAllowed/confirmation-required");
      expect(await refusalOf(destroy("tank/data", { id: crypto.randomUUID(), typed: "tank/data" }))).toBe(
        "NotAllowed/confirmation-required",
      );
      expect(await datasetNames()).toContain("tank/data");
    });

    it("with the wrong typed text, or one issued for another target", async () => {
      const { id } = await confirmed("tank/data");
      expect(await refusalOf(destroy("tank/data", { id, typed: "tank/Data" }))).toBe("NotAllowed/confirmation-mismatch");
      const other = await confirmed("tank/other");
      expect(await refusalOf(destroy("tank/data", { id: other.id, typed: "tank/data" }))).toBe("NotAllowed/confirmation-mismatch");
      expect(await datasetNames()).toContain("tank/data");
    });

    it("with an expired confirmation, or one used already", async () => {
      const late = await confirmed("tank/data");
      setup.advance(CONFIRMATION_LIFETIME_MS);
      expect(await refusalOf(destroy("tank/data", late))).toBe("NotAllowed/confirmation-expired");
      const used = await confirmed("tank/data");
      await refusalOf(destroy("tank/data", { id: used.id, typed: "wrong" }));
      expect(await refusalOf(destroy("tank/data", used))).toBe("NotAllowed/confirmation-expired");
      expect(await datasetNames()).toContain("tank/data");
    });

    it("with a stale confirmation: a snapshot appeared below the target since it was issued", async () => {
      const confirmation = await confirmed("tank/data");
      fakes().zfsHost.addSnapshot({ dataset: "tank/data/child", name: "new" });
      expect(await refusalOf(destroy("tank/data", confirmation))).toBe("NotAllowed/confirmation-stale");
      expect(await datasetNames()).toContain("tank/data");
    });

    it("with a stale confirmation: the dry run fails now, as a clone elsewhere appeared", async () => {
      const confirmation = await confirmed("tank/data");
      fakes().zfsHost.addSnapshot({ dataset: "tank/data", name: "origin" });
      fakes().zfsHost.addDataset("tank", { name: "clone" });
      fakes().zfsHost.addClone("tank/data@origin", "tank/clone");
      expect(await refusalOf(destroy("tank/data", confirmation))).toBe("NotAllowed/confirmation-stale");
      expect(await refusalOf(destroy("tank/data", confirmation))).toBe("NotAllowed/confirmation-expired");
    });

    it("for the root dataset", async () => {
      expect(await refusalOf(destroy("tank", { id: crypto.randomUUID(), typed: "tank" }))).toBe("NotAllowed/root-dataset");
    });

    it("for a zvol, which zvol.* operations take", async () => {
      expect(await refusalOf(destroy("tank/data/vm", { id: crypto.randomUUID(), typed: "tank/data/vm" }))).toBe("InvalidArguments");
    });

    it("for a system pool, an unknown pool and an unlisted dataset", async () => {
      fakes().zfsHost.addPool({ name: "stranger", guid: "999", imported: true, datasets: [{ name: "a" }] });
      expect(await refusalOf(destroy("stranger/a", { id: crypto.randomUUID(), typed: "stranger/a" }))).toBe("NotAllowed");
      expect(await refusalOf(destroy("tank/ghost", { id: crypto.randomUUID(), typed: "tank/ghost" }))).toBe("NotFound");
      rebuild({ protectedPools: ["tank"] });
      expect(await refusalOf(destroy("tank/data", { id: crypto.randomUUID(), typed: "tank/data" }))).toBe("NotAllowed");
    });

    it("while the pool is in use", async () => {
      const confirmation = await confirmed("tank/data");
      setup.host.context.poolUse.begin("tank", "files");
      expect(await refusalOf(destroy("tank/data", confirmation))).toBe("Busy");
    });

    it("with a bind mount elsewhere, or a zvol below it held", async () => {
      rebuild({ tree: { mounts: [{ majorMinor: "0:50", mountPoint: "/srv/share", source: "tank/data", fileSystemType: "zfs" }] } });
      expect(await refusalOf(destroy("tank/data", { id: crypto.randomUUID(), typed: "tank/data" }))).toBe("NotAllowed/target-in-use");
      rebuild({ tree: { zvols: [{ zvol: "tank/data/vm", device: { name: "zd0", majorMinor: "230:0", holders: ["dm-0"] } }] } });
      expect(await refusalOf(destroy("tank/data", { id: crypto.randomUUID(), typed: "tank/data" }))).toBe("NotAllowed/target-in-use");
      expect(await datasetNames()).toContain("tank/data");
    });
  });
});

describe("a pool imported read-only", () => {
  beforeEach(() => reopenReadOnly(fakes(), "tank"));

  it("refuses a create, a property change, a rename and a destroy (pool-read-only), changing nothing", async () => {
    const before = await datasetNames();
    await expect(handlers()["dataset.create"]({ dataset: "tank/data/photos" }, call)).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(handlers()["dataset.setProperties"]({ dataset: "tank/data", changes: { accessTime: false } }, call)).rejects.toMatchObject(
      readOnlyRefusal("tank"),
    );
    await expect(handlers()["dataset.rename"]({ dataset: "tank/other", newName: "tank/renamed" }, call)).rejects.toMatchObject(
      readOnlyRefusal("tank"),
    );
    await expect(issue("tank/other")).rejects.toMatchObject(readOnlyRefusal("tank"));
    await expect(destroy("tank/other", { id: crypto.randomUUID(), typed: "tank/other" })).rejects.toMatchObject(readOnlyRefusal("tank"));
    expect(await datasetNames()).toEqual(before);
  });

  it("still reads a dataset's properties", async () => {
    expect(await refusalOf(handlers()["dataset.getProperties"]({ dataset: "tank/data" }, call))).toBe("none");
  });
});
