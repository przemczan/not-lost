import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CommandTimedOut, ZfsOperationFailed } from "../../src/errors.ts";
import { isPartition, partitionNumberOf, partitionUuidOf, partitionsOf, resolveParentDisks } from "../../src/real/blockDevices.ts";
import { ZFS_POOL_TIMEOUT_MS } from "../../src/real/timeouts.ts";
import { ZfsFileSystem } from "../../src/real/zfsFileSystem.ts";
import { readFixture } from "../support/fixture.ts";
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
    const runner = new RecordingRunner().replyAlways((argv) => {
      if (argv[0] === "zdb") return { exitCode: 2 };
      if (argv[1] === "import") return { stdout: importable };
      if (argv[1] === "list") return { stdout: "tank\t7\t100\t10\t90\tONLINE\toff\n" };
      return { stdout: status };
    });
    const port = new ZfsFileSystem({ runner, blockDevices });

    expect((await port.listImportablePools()).map((pool) => pool.devices)).toEqual([["sdb", "sdc"]]);
    expect((await port.listImportedPools()).map((pool) => pool.devices)).toEqual([["sdb"]]);
  });
});

describe("partitions and their unique ids", () => {
  let root: string;
  let locations: { devRoot: string; sysfsRoot: string };
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "notlost-blockdev-"));
    locations = await blockTree(root);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it("tells partitions from disks, lists a disk's partitions and finds a partition's PARTUUID and number", async () => {
    expect(await isPartition("sdb1", locations)).toBe(true);
    expect(await isPartition("sdc", locations)).toBe(false);
    expect(await partitionsOf("sdc", locations)).toEqual(["sdc1", "sdc9"]);
    expect(await partitionsOf("sdx", locations)).toEqual([]);
    expect(await partitionUuidOf("sdb1", locations)).toBe(UUID_B);
    expect(await partitionUuidOf("sdc", locations)).toBeNull();
    expect(await partitionNumberOf("sdc9", locations)).toBe(9);
    expect(await partitionNumberOf("sdc", locations)).toBeNull();
    expect(await partitionNumberOf("sdx", locations)).toBeNull();
  });
});

const UUID_B = "7d1f3c2a-9e84-4b16-b0a5-63e2c8f4d917";
const UUID_D = "0c9b8a7d-6e5f-4a3b-9c2d-1e0f2a3b4c5d";

/** `sdb1` and `sdd1`, partitions with a PARTUUID each; `sdc`, a disk ZFS partitioned itself (`sdc1`, `sdc9`). */
async function blockTree(root: string): Promise<{ devRoot: string; sysfsRoot: string }> {
  const dev = path.join(root, "dev");
  const sys = path.join(root, "sys");
  await mkdir(path.join(dev, "disk/by-id"), { recursive: true });
  await mkdir(path.join(dev, "disk/by-partuuid"), { recursive: true });
  await mkdir(path.join(sys, "class/block"), { recursive: true });
  for (const [disk, partitions] of [
    ["sdb", ["sdb1"]],
    ["sdc", ["sdc1", "sdc9"]],
    ["sdd", ["sdd1"]],
  ] as const) {
    await mkdir(path.join(sys, "devices/block", disk), { recursive: true });
    await symlink(`../../devices/block/${disk}`, path.join(sys, "class/block", disk));
    await writeFile(path.join(dev, disk), "");
    for (const partition of partitions) {
      await mkdir(path.join(sys, "devices/block", disk, partition), { recursive: true });
      await writeFile(path.join(sys, "devices/block", disk, partition, "partition"), `${partition.slice(disk.length)}\n`);
      await symlink(`../../devices/block/${disk}/${partition}`, path.join(sys, "class/block", partition));
      await writeFile(path.join(dev, partition), "");
    }
  }
  await symlink("../../sdb1", path.join(dev, "disk/by-id/usb-WD_Elements-0:0-part2"));
  await symlink("../../sdb1", path.join(dev, "disk/by-partuuid", UUID_B));
  await symlink("../../sdd1", path.join(dev, "disk/by-partuuid", UUID_D));
  return { devRoot: dev, sysfsRoot: sys };
}

/**
 * A runner answering `zdb -l` from these labels by device name (an error is thrown, as the runner rejects), and the
 * zpool listings from these outputs.
 */
function hostWith(labels: Record<string, string | Error>, outputs: { import?: string; list?: string; status?: string }) {
  return new RecordingRunner().replyAlways((argv) => {
    if (argv[0] === "zdb") {
      const label = labels[path.basename(argv.at(-1) ?? "")];
      if (label instanceof Error) throw label;
      return label === undefined ? { exitCode: 2, stdout: readFixture("zdb/label-none.txt") } : { stdout: label };
    }
    if (argv[1] === "import") return { stdout: outputs.import ?? "" };
    if (argv[1] === "list") return { stdout: outputs.list ?? "" };
    return { stdout: outputs.status ?? "" };
  });
}

/** One pool's block of `zpool import`, with these lines of its config tree below the pool. */
function importBlock(name: string, guid: string, tree: string[]): string {
  return [`   pool: ${name}`, `     id: ${guid}`, "  state: ONLINE", " config:", "", `\t${name}  ONLINE`, ...tree, ""].join("\n");
}

/** `zpool status -P -L` of the imported pool `backup`, with these lines of its config tree below the pool. */
function statusWith(leaves: string[]): string {
  return ["  pool: backup", " state: ONLINE", "config:", "", "\tNAME   STATE", "\tbackup  ONLINE", ...leaves, ""].join("\n");
}

/** `zpool status -p` of the imported pool `vault`, with these leaves right below the pool. */
function statusTree(leaves: string[]): string {
  return [
    "  pool: vault",
    " state: ONLINE",
    "config:",
    "",
    "\tNAME   STATE  READ WRITE CKSUM",
    "\tvault  ONLINE  0 0 0",
    ...leaves,
    "",
  ].join("\n");
}

describe("ZfsFileSystem layout and members", () => {
  let root: string;
  let blockDevices: { devRoot: string; sysfsRoot: string };
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "notlost-blockdev-"));
    blockDevices = await blockTree(root);
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  const mirrorLabel = readFixture("zdb/label-mirror-partitions.txt");
  /** The same mirror, read from its other side: the label's own guid is the first child's. */
  const otherSideLabel = mirrorLabel.replace(/^ {4}guid: 222333444555666777$/m, "    guid: 111222333444555666");

  it("reads a mirror on two partitions: each side's vdev GUID, disk and PARTUUID", async () => {
    const runner = hostWith(
      { sdb1: otherSideLabel, sdd1: mirrorLabel },
      {
        import: importBlock("vault", "9876543210987654321", [
          "\t  mirror-0  ONLINE",
          "\t    usb-WD_Elements-0:0-part2  ONLINE",
          "\t    sdd1  ONLINE",
        ]),
      },
    );
    const [pool] = await new ZfsFileSystem({ runner, blockDevices }).listImportablePools();
    expect(pool).toMatchObject({
      devices: ["sdb", "sdd"],
      layout: "mirror",
      members: [
        { vdevGuid: "111222333444555666", disk: "sdb", partitionUuid: UUID_B, partitionNumber: 1, wholeDisk: false },
        { vdevGuid: "222333444555666777", disk: "sdd", partitionUuid: UUID_D, partitionNumber: 1, wholeDisk: false },
      ],
    });
    expect(runner.argvs.filter((argv) => argv[0] === "zdb")).toEqual([
      ["zdb", "-l", path.join(blockDevices.devRoot, "sdb1")],
      ["zdb", "-l", path.join(blockDevices.devRoot, "sdd1")],
    ]);
  });

  it("lists a mirror's missing side by the vdev GUID the present side's label names, imported or not", async () => {
    const runner = hostWith(
      { sdb1: readFixture("zdb/label-mirror-one-side-missing.txt") },
      {
        import: importBlock("vault", "9876543210987654321", [
          "\t  mirror-0  DEGRADED",
          "\t    sdb1  ONLINE",
          "\t    222333444555666777  UNAVAIL  cannot open",
        ]),
        list: "vault\t9876543210987654321\t100\t10\t90\tDEGRADED\toff\n",
        status: statusTree([
          "\t  mirror-0  DEGRADED  0 0 0",
          `\t    ${path.join(blockDevices.devRoot, "sdb1")}  ONLINE  0 0 0`,
          "\t    222333444555666777  UNAVAIL  0 0 0  was /dev/sdc1",
        ]),
      },
    );
    const fileSystem = new ZfsFileSystem({ runner, blockDevices });
    const [importable] = await fileSystem.listImportablePools();
    expect(importable).toMatchObject({
      layout: "mirror",
      members: [{ vdevGuid: "111222333444555666", disk: "sdb", partitionUuid: UUID_B, partitionNumber: 1, wholeDisk: false }],
      absentMembers: ["222333444555666777"],
    });
    const [imported] = await fileSystem.listImportedPools();
    expect(imported).toMatchObject({ layout: "mirror", members: importable?.members, absentMembers: ["222333444555666777"] });
  });

  it("lists no absent member of a mirror with both sides present", async () => {
    const runner = hostWith(
      { sdb1: otherSideLabel, sdd1: mirrorLabel },
      { import: importBlock("vault", "9876543210987654321", ["\t  mirror-0  ONLINE", "\t    sdb1  ONLINE", "\t    sdd1  ONLINE"]) },
    );
    const [pool] = await new ZfsFileSystem({ runner, blockDevices }).listImportablePools();
    expect(pool).toMatchObject({ layout: "mirror", absentMembers: [] });
  });

  it("reads a Whole disk's label from the partition ZFS made when zpool names the disk", async () => {
    const runner = hostWith(
      { sdc1: readFixture("zdb/label-single-whole-disk.txt") },
      { import: importBlock("backup", "12345678901234567890", ["\t  sdc  ONLINE"]) },
    );
    const [pool] = await new ZfsFileSystem({ runner, blockDevices }).listImportablePools();
    expect(pool).toMatchObject({
      layout: "single",
      members: [{ vdevGuid: "3456789012345678901", disk: "sdc", partitionUuid: null, partitionNumber: null, wholeDisk: true }],
    });
    expect(runner.argvs.filter((argv) => argv[0] === "zdb").map((argv) => path.basename(argv.at(-1) ?? ""))).toEqual(["sdc", "sdc1"]);
  });

  it("leaves out a device whose label is another pool's, and is other when no label can be read", async () => {
    const runner = hostWith(
      { sdb1: readFixture("zdb/label-single-whole-disk.txt") },
      { import: importBlock("elsewhere", "1", ["\t  sdb1  ONLINE"]) },
    );
    expect(await new ZfsFileSystem({ runner, blockDevices }).listImportablePools()).toEqual([
      {
        name: "elsewhere",
        guid: "1",
        state: "ONLINE",
        heldElsewhere: false,
        devices: ["sdb"],
        layout: "other",
        members: [],
        absentMembers: [],
      },
    ]);
  });

  it("leaves out a device whose label read times out, and still lists the pool", async () => {
    const runner = hostWith(
      { sdb1: otherSideLabel, sdd1: new CommandTimedOut(["zdb", "-l", "sdd1"], 10_000) },
      {
        import: importBlock("vault", "9876543210987654321", [
          "\t  mirror-0  ONLINE",
          "\t    usb-WD_Elements-0:0-part2  ONLINE",
          "\t    sdd1  ONLINE",
        ]),
      },
    );
    const [pool] = await new ZfsFileSystem({ runner, blockDevices }).listImportablePools();
    expect(pool?.members).toEqual([
      { vdevGuid: "111222333444555666", disk: "sdb", partitionUuid: UUID_B, partitionNumber: 1, wholeDisk: false },
    ]);
  });

  it("reads an imported pool's labels once while its leaves stay the same, and again once they change", async () => {
    const outputs = {
      list: "backup\t12345678901234567890\t100\t10\t90\tONLINE\toff\n",
      status: statusWith([`\t  ${path.join(blockDevices.devRoot, "sdc1")}  ONLINE`]),
    };
    const runner = hostWith({ sdc1: readFixture("zdb/label-single-whole-disk.txt") }, outputs);
    const fileSystem = new ZfsFileSystem({ runner, blockDevices });
    const zdbCalls = () => runner.argvs.filter((argv) => argv[0] === "zdb").length;

    const [first] = await fileSystem.listImportedPools();
    expect(first).toMatchObject({ layout: "single", members: [{ vdevGuid: "3456789012345678901" }] });
    expect(await fileSystem.listImportedPools()).toEqual([first]);
    expect(zdbCalls()).toBe(1);

    outputs.status = statusWith([
      "\t  mirror-0  ONLINE",
      `\t    ${path.join(blockDevices.devRoot, "sdc1")}  ONLINE`,
      `\t    ${path.join(blockDevices.devRoot, "sdd1")}  ONLINE`,
    ]);
    await fileSystem.listImportedPools();
    expect(zdbCalls()).toBe(3);
  });

  it("is other for a mirror whose two sides are on one disk", async () => {
    const runner = hostWith(
      { sdc1: otherSideLabel, sdc9: mirrorLabel },
      { import: importBlock("vault", "9876543210987654321", ["\t  mirror-0  ONLINE", "\t    sdc1  ONLINE", "\t    sdc9  ONLINE"]) },
    );
    const [pool] = await new ZfsFileSystem({ runner, blockDevices }).listImportablePools();
    expect(pool?.layout).toBe("other");
    expect(pool?.members.map((member) => member.disk)).toEqual(["sdc", "sdc"]);
  });

  it("is other for a mirror with a spare, and lists only its data devices as members", async () => {
    const status = [
      "  pool: vault",
      " state: ONLINE",
      "config:",
      "",
      "\tNAME   STATE",
      "\tvault  ONLINE",
      "\t  mirror-0  ONLINE",
      `\t    ${path.join(blockDevices.devRoot, "sdb1")}  ONLINE`,
      `\t    ${path.join(blockDevices.devRoot, "sdd1")}  ONLINE`,
      "\tspares",
      `\t  ${path.join(blockDevices.devRoot, "sdc1")}  AVAIL`,
      "",
    ].join("\n");
    const runner = hostWith(
      { sdb1: otherSideLabel, sdd1: mirrorLabel, sdc1: readFixture("zdb/label-spare.txt") },
      { list: "vault\t9876543210987654321\t100\t10\t90\tONLINE\toff\n", status },
    );
    const [pool] = await new ZfsFileSystem({ runner, blockDevices }).listImportedPools();
    expect(pool?.layout).toBe("other");
    expect(pool?.members.map((member) => member.vdevGuid)).toEqual(["111222333444555666", "222333444555666777"]);
  });

  /** The config tree of `vault` while its side on `sdc1` is replaced by `sdd1`, by path under the test's `/dev`. */
  const statusLines = () => [
    "\t  mirror-0  ONLINE  0 0 0",
    `\t    ${path.join(blockDevices.devRoot, "sdb1")}  ONLINE  0 0 0`,
    "\t    replacing-1  ONLINE  0 0 0",
    `\t      ${path.join(blockDevices.devRoot, "sdc1")}  ONLINE  3 0 12`,
    `\t      ${path.join(blockDevices.devRoot, "sdd1")}  ONLINE  0 0 0  (resilvering)`,
  ];

  describe("a side being replaced", () => {
    const replacingLabel = readFixture("zdb/label-mirror-replacing.txt");
    /** The same label read from another leaf: only its own guid differs. */
    const labelOf = (guid: string) => replacingLabel.replace(/^ {4}guid: 333444555666777888$/m, `    guid: ${guid}`);
    const guidLines = [
      "\t  5550001112223334445  ONLINE  0 0 0",
      "\t    111222333444555666  ONLINE  0 0 0",
      "\t    4040404040404040404  ONLINE  0 0 0",
      "\t      222333444555666777  ONLINE  3 0 12",
      "\t      333444555666777888  ONLINE  0 0 0",
    ];

    it("is a mirror with its three leaves as members, the old and new leaf of the side on different disks", async () => {
      const runner = hostWith(
        { sdb1: labelOf("111222333444555666"), sdc1: labelOf("222333444555666777"), sdd1: replacingLabel },
        { list: "vault\t9876543210987654321\t100\t10\t90\tONLINE\toff\n", status: statusTree(statusLines()) },
      );
      const [pool] = await new ZfsFileSystem({ runner, blockDevices }).listImportedPools();
      expect(pool).toMatchObject({ devices: ["sdb", "sdc", "sdd"], layout: "mirror", absentMembers: [] });
      expect(pool?.members.map((member) => [member.vdevGuid, member.disk])).toEqual([
        ["111222333444555666", "sdb"],
        ["222333444555666777", "sdc"],
        ["333444555666777888", "sdd"],
      ]);
    });

    it("reads each leaf's side of the replacing vdev into the status", async () => {
      const runner = new RecordingRunner().reply({ stdout: statusTree(statusLines()) }).reply({ stdout: statusTree(guidLines) });
      const { members } = await new ZfsFileSystem({ runner, blockDevices }).poolStatus("vault");
      expect(members.map(({ vdevGuid, device, replacing, checksumErrors }) => [vdevGuid, device, replacing, checksumErrors])).toEqual([
        ["111222333444555666", "sdb", null, 0],
        ["222333444555666777", "sdc", "old", 12],
        ["333444555666777888", "sdd", "new", 0],
      ]);
    });

    it("replaces by the old leaf's GUID, never -f, and answers the new leaf's GUID from the leaf the device resolves to", async () => {
      const runner = new RecordingRunner()
        .reply({})
        .reply({ stdout: statusTree(statusLines()) })
        .reply({ stdout: statusTree(guidLines) });
      const ref = `/dev/disk/by-partuuid/${UUID_D}`;
      const added = await new ZfsFileSystem({ runner, blockDevices }).replaceMirrorDevice("vault", "222333444555666777", ref);
      expect(added).toEqual({ vdevGuid: "333444555666777888" });
      expect(runner.argvs).toEqual([
        ["zpool", "replace", "vault", "222333444555666777", ref],
        ["zpool", "status", "-P", "-L", "-p", "vault"],
        ["zpool", "status", "-g", "-p", "vault"],
      ]);
      expect(runner.calls[0]?.options.timeoutMs).toBe(ZFS_POOL_TIMEOUT_MS);
    });

    it("attaches to a Single pool's leaf and finds the new leaf on a partition of the Whole disk it was given", async () => {
      await symlink("../../sdc", path.join(blockDevices.devRoot, "disk/by-id/usb-Toshiba_Canvio-0:0"));
      const runner = new RecordingRunner()
        .reply({})
        .reply({
          stdout: statusTree([
            "\t  mirror-0  ONLINE  0 0 0",
            `\t    ${path.join(blockDevices.devRoot, "sdb1")}  ONLINE  0 0 0`,
            `\t    ${path.join(blockDevices.devRoot, "sdc1")}  ONLINE  0 0 0  (resilvering)`,
          ]),
        })
        .reply({ stdout: statusTree(["\t  77  ONLINE  0 0 0", "\t    31  ONLINE  0 0 0", "\t    32  ONLINE  0 0 0"]) });
      const ref = "/dev/disk/by-id/usb-Toshiba_Canvio-0:0";
      const added = await new ZfsFileSystem({ runner, blockDevices }).attachMirrorDevice("vault", "31", ref);
      expect(added).toEqual({ vdevGuid: "32" });
      expect(runner.argvs[0]).toEqual(["zpool", "attach", "vault", "31", ref]);
    });

    it("fails when the status shows no leaf on the device", async () => {
      const runner = new RecordingRunner()
        .reply({})
        .reply({ stdout: statusTree([`\t  ${path.join(blockDevices.devRoot, "sdb1")}  ONLINE  0 0 0`]) })
        .reply({ stdout: statusTree(["\t  31  ONLINE  0 0 0"]) });
      await expect(
        new ZfsFileSystem({ runner, blockDevices }).attachMirrorDevice("vault", "31", `/dev/disk/by-partuuid/${UUID_D}`),
      ).rejects.toBeInstanceOf(ZfsOperationFailed);
    });
  });

  it("names each status member's disk, as the listings resolve devices, and a file-backed leaf by its path", async () => {
    const runner = new RecordingRunner()
      .reply({
        stdout: statusTree([
          `\t  ${path.join(blockDevices.devRoot, "sdb1")}  ONLINE  0 0 0`,
          `\t  ${path.join(blockDevices.devRoot, "sdc1")}  ONLINE  0 0 0`,
          "\t  /var/pools/file0  ONLINE  0 0 0",
        ]),
      })
      .reply({ stdout: statusTree(["\t  31  ONLINE  0 0 0", "\t  32  ONLINE  0 0 0", "\t  33  ONLINE  0 0 0"]) });
    const { members } = await new ZfsFileSystem({ runner, blockDevices }).poolStatus("vault");
    expect(members.map(({ vdevGuid, device }) => [vdevGuid, device])).toEqual([
      ["31", "sdb"],
      ["32", "sdc"],
      ["33", "/var/pools/file0"],
    ]);
  });
});
