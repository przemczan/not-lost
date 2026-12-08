import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BlockUsage } from "./blockUsage.ts";
import { toHelperFailure } from "./failure.ts";
import { writeBlockTree } from "./testing/blockTree.ts";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-helper-block-usage-"));
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

const SDB = {
  name: "sdb",
  majorMinor: "8:16",
  partitions: [
    { name: "sdb1", majorMinor: "8:17" },
    { name: "sdb2", majorMinor: "8:18", holders: ["dm-0"] },
  ],
};

describe("BlockUsage", () => {
  it("lists a disk and its partitions with their major:minor", async () => {
    const usage = new BlockUsage(writeBlockTree(directory, { disks: [SDB] }));
    expect(await usage.diskDevices("sdb")).toEqual([
      { name: "sdb", majorMinor: "8:16" },
      { name: "sdb1", majorMinor: "8:17" },
      { name: "sdb2", majorMinor: "8:18" },
    ]);
  });

  it("reads mounts by major:minor, swap by device path and holders from sysfs", async () => {
    const usage = new BlockUsage(
      writeBlockTree(directory, {
        disks: [SDB],
        mounts: [{ majorMinor: "8:17", mountPoint: "/media/my\\040disk", source: "/dev/disk/by-label/x" }],
        swaps: ["/dev/sdb1"],
      }),
    );
    expect(await usage.diskUse("sdb")).toEqual({ mounted: ["sdb1"], inSwap: ["sdb1"], held: ["sdb2"] });
  });

  it("answers nothing in use for an idle disk", async () => {
    const usage = new BlockUsage(writeBlockTree(directory, { disks: [{ name: "sdb", majorMinor: "8:16" }] }));
    expect(await usage.diskUse("sdb")).toEqual({ mounted: [], inSwap: [], held: [] });
  });

  it("refuses a name that isn't a whole disk's, and a disk sysfs doesn't have", async () => {
    const usage = new BlockUsage(writeBlockTree(directory, { disks: [SDB] }));
    for (const name of ["../sdb", "sdb1", "nvme0n1", "sdc"]) {
      await expect(
        usage.diskDevices(name).catch((error: unknown) => toHelperFailure(error).code),
        name,
      ).resolves.toBe("NotFound");
    }
  });
});
