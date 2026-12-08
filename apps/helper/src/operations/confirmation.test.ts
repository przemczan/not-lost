import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirmationOperationSchema, helperOperations } from "@notlost/contracts";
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
});
