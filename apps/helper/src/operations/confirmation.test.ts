import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirmationOperationSchema, helperOperations, MEBIBYTE } from "@notlost/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CONFIRMATION_LIFETIME_MS } from "../confirmations.ts";
import { createDatasetHost, refusalOf, START_MS, TANK_GUID, type DatasetHost } from "../testing/datasetHost.ts";
import { confirmationHandlers, confirmedOperations } from "./confirmation.ts";

const call = { signal: new AbortController().signal };

let directory: string;
let setup: DatasetHost;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-confirmation-"));
  setup = createDatasetHost(directory);
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

const issue = (target: string) =>
  confirmationHandlers(setup.host.context)["confirmation.issue"]({ operation: "dataset.destroy", target }, call);

const issueZvol = (target: string) =>
  confirmationHandlers(setup.host.context)["confirmation.issue"]({ operation: "zvol.destroy", target }, call);
const issueResize = (target: string, sizeBytes: number) =>
  confirmationHandlers(setup.host.context)["confirmation.issue"]({ operation: "zvol.resize", target, sizeBytes }, call);

describe("confirmation.issue", () => {
  it("has an entry for every operation the contract names", () => {
    expect(Object.keys(confirmedOperations).toSorted()).toEqual([...confirmationOperationSchema.options].toSorted());
  });

  it("issues a dataset destroy with the full name as the phrase and what goes as the preview", async () => {
    const issued = await issue("tank/data");
    expect(helperOperations["confirmation.issue"].result.safeParse(issued).success).toBe(true);
    expect(issued.phrase).toBe("tank/data");
    expect(issued.expiresAt).toBe(new Date(START_MS + CONFIRMATION_LIFETIME_MS).toISOString());
    expect(issued.preview).toEqual({
      operation: "dataset.destroy",
      dataset: "tank/data",
      goes: { datasets: ["tank/data", "tank/data/child"], zvols: ["tank/data/vm"], snapshots: ["tank/data/child@s1"] },
      reclaimBytes: 180,
    });
  });

  it("changes nothing on the host", async () => {
    await issue("tank/data");
    expect((await setup.host.fakes.fileSystem.listDatasets("tank")).map((dataset) => dataset.name)).toContain("tank/data/child");
  });

  it("journals the confirmation id and the identity", async () => {
    const issued = await issue("tank/data");
    expect(setup.host.logger.lines.at(-1)?.fields).toEqual({
      operation: "confirmation.issue:dataset.destroy",
      target: "tank/data",
      identity: `${TANK_GUID}/tank/data`,
      confirmationId: issued.confirmationId,
      outcome: "ok",
    });
  });

  it("runs the dataset-target checks", async () => {
    expect(await refusalOf(issue("tank"))).toBe("NotAllowed/root-dataset");
    expect(await refusalOf(issue("tank/data/vm"))).toBe("InvalidArguments");
    expect(await refusalOf(issue("tank/ghost"))).toBe("NotFound");
    setup.host.fakes.zfsHost.addPool({ name: "stranger", guid: "999", imported: true, datasets: [{ name: "a" }] });
    expect(await refusalOf(issue("stranger/a"))).toBe("NotAllowed");
    const end = setup.host.context.poolUse.begin("tank", "rsync");
    expect(await refusalOf(issue("tank/data"))).toBe("Busy");
    end();
    setup = createDatasetHost(directory, { protectedPools: ["tank"] });
    expect(await refusalOf(issue("tank/data"))).toBe("NotAllowed");
    setup = createDatasetHost(directory, {
      tree: { mounts: [{ majorMinor: "0:50", mountPoint: "/srv/share", source: "tank/data/child", fileSystemType: "zfs" }] },
    });
    expect(await refusalOf(issue("tank/data"))).toBe("NotAllowed/target-in-use");
  });

  it("refuses with the host's message when the dry run fails", async () => {
    setup.host.fakes.zfsHost.addSnapshot({ dataset: "tank/data", name: "origin" });
    setup.host.fakes.zfsHost.addDataset("tank", { name: "clone" });
    setup.host.fakes.zfsHost.addClone("tank/data@origin", "tank/clone");
    await expect(issue("tank/data")).rejects.toMatchObject({ code: "CommandFailed", message: expect.stringContaining("dependent clones") });
    expect(setup.host.logger.lines.at(-1)?.fields).toMatchObject({ outcome: "failed", code: "CommandFailed" });
  });

  describe("zvol.destroy", () => {
    it("issues with the full name as the phrase and the zvol's snapshots as the preview", async () => {
      setup.host.fakes.zfsHost.addSnapshot({ dataset: "tank/data/vm", name: "s1" });
      const issued = await issueZvol("tank/data/vm");
      expect(helperOperations["confirmation.issue"].result.safeParse(issued).success).toBe(true);
      expect(issued.phrase).toBe("tank/data/vm");
      expect(issued.preview).toEqual({
        operation: "zvol.destroy",
        zvol: "tank/data/vm",
        snapshots: ["tank/data/vm@s1"],
        reclaimBytes: expect.any(Number),
      });
    });

    it("refuses a filesystem", async () => {
      expect(await refusalOf(issueZvol("tank/data"))).toBe("NotAllowed/not-a-zvol");
    });
  });

  describe("zvol.resize", () => {
    beforeEach(() => {
      setup.host.fakes.zfsHost.addDataset("tank", { name: "disk", type: "zvol", sizeBytes: 8 * MEBIBYTE });
    });

    it("issues a shrink with the full name as the phrase and the bytes lost as the preview", async () => {
      const issued = await issueResize("tank/disk", 3 * MEBIBYTE);
      expect(helperOperations["confirmation.issue"].result.safeParse(issued).success).toBe(true);
      expect(issued.phrase).toBe("tank/disk");
      expect(issued.preview).toEqual({
        operation: "zvol.resize",
        zvol: "tank/disk",
        sizeBytesNow: 8 * MEBIBYTE,
        sizeBytesAfter: 3 * MEBIBYTE,
        bytesLost: 5 * MEBIBYTE,
      });
      expect(setup.host.logger.lines.at(-1)?.fields).toMatchObject({
        operation: "confirmation.issue:zvol.resize",
        identity: `${TANK_GUID}/tank/disk`,
        confirmationId: issued.confirmationId,
      });
    });

    it("refuses a grow, the same size, a size that isn't a whole MiB and a filesystem", async () => {
      expect(await refusalOf(issueResize("tank/disk", 16 * MEBIBYTE))).toBe("NotAllowed/not-a-shrink");
      expect(await refusalOf(issueResize("tank/disk", 8 * MEBIBYTE))).toBe("NotAllowed/same-size");
      expect(await refusalOf(issueResize("tank/disk", MEBIBYTE - 1))).toBe("NotAllowed/invalid-size");
      expect(await refusalOf(issueResize("tank/data", MEBIBYTE))).toBe("NotAllowed/not-a-zvol");
    });
  });
});
