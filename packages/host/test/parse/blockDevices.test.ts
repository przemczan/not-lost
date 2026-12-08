import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveParentDisks } from "../../src/real/blockDevices.ts";
import { ZfsFileSystem } from "../../src/real/zfsFileSystem.ts";
import { RecordingRunner } from "../support/recordingRunner.ts";

describe("resolveParentDisks", () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "notlost-blockdev-"));
    const dev = path.join(root, "dev");
    const sys = path.join(root, "sys");
    await mkdir(path.join(dev, "disk/by-id"), { recursive: true });
    await mkdir(path.join(sys, "class/block"), { recursive: true });
    await mkdir(path.join(sys, "devices/block/sdb/sdb1"), { recursive: true });
    await writeFile(path.join(sys, "devices/block/sdb/sdb1/partition"), "1\n");
    await mkdir(path.join(sys, "devices/block/sdc"), { recursive: true });
    await symlink("../../devices/block/sdb/sdb1", path.join(sys, "class/block/sdb1"));
    await symlink("../../devices/block/sdc", path.join(sys, "class/block/sdc"));
    for (const name of ["sdb1", "sdc"]) await writeFile(path.join(dev, name), "");
    await symlink("../../sdb1", path.join(dev, "disk/by-id/ata-X-part1"));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("resolves names, by-id names and absolute paths to the parent disk, once each", async () => {
    const locations = { devRoot: path.join(root, "dev"), sysfsRoot: path.join(root, "sys") };
    expect(await resolveParentDisks(["ata-X-part1", "sdb1", path.join(root, "dev/sdc"), "sdc"], locations)).toEqual(["sdb", "sdc"]);
  });

  it("leaves out what is not under /dev", async () => {
    const locations = { devRoot: path.join(root, "dev"), sysfsRoot: path.join(root, "sys") };
    expect(await resolveParentDisks(["/var/pools/file.img", "missing"], locations)).toEqual([]);
  });

  it("gives the ZFS file system's pools the parent disks of their leaf vdevs", async () => {
    const blockDevices = { devRoot: path.join(root, "dev"), sysfsRoot: path.join(root, "sys") };
    const importable = [
      "   pool: vault",
      "     id: 42",
      "  state: ONLINE",
      " config:",
      "",
      "\tvault            ONLINE",
      "\t  mirror-0       ONLINE",
      "\t    ata-X-part1  ONLINE",
      "\t    sdc          ONLINE",
      "",
    ].join("\n");
    const status = [
      "  pool: tank",
      " state: ONLINE",
      "config:",
      "",
      "\tNAME   STATE",
      "\ttank   ONLINE",
      `\t  ${path.join(root, "dev/sdb1")}  ONLINE`,
      "",
    ].join("\n");
    const runner = new RecordingRunner()
      .reply({ stdout: importable })
      .reply({ stdout: "tank\t7\t100\t10\t90\tONLINE\n" })
      .reply({ stdout: status });
    const port = new ZfsFileSystem({ runner, blockDevices });

    expect((await port.listImportablePools()).map((pool) => pool.devices)).toEqual([["sdb", "sdc"]]);
    expect((await port.listImportedPools()).map((pool) => pool.devices)).toEqual([["sdb"]]);
  });
});
