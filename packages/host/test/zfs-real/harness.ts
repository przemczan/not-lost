import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, rmdir, truncate, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FileSystemHarness } from "../../src/contract/fileSystem.contract.ts";
import type { ZfsHarness } from "../../src/contract/zfs.contract.ts";
import { runChecked, createCommandRunner } from "../../src/real/runner.ts";
import { parseZdbLabel } from "../../src/real/parse/zdbLabel.ts";
import { RealZfsPort } from "../../src/real/zfs.ts";
import { ZfsFileSystem } from "../../src/real/zfsFileSystem.ts";

const POOL_PREFIX = "notlost-test-";
const POOL_SIZE_BYTES = 128 * 1024 * 1024;

const newPoolName = () => `${POOL_PREFIX}${randomBytes(4).toString("hex")}`;
const LOOP_DEVICE = /^\/dev\/loop\d+$/;
const PARTUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Whether the tools `blankDevice` needs are there; without them the create and destroy cases are skipped. */
const canMakeLoopDevices = ["losetup", "sgdisk", "udevadm"].every(
  (tool) => spawnSync(tool, ["--version"], { stdio: "ignore" }).status === 0,
);

/**
 * Real pools on sparse files in a fresh directory, with `ZfsFileSystem` and `RealZfsPort` on one runner, as
 * `createRealHost` builds them. Cleanup destroys only the pools this harness created, by exact name, and removes only
 * its own directory.
 */
async function filePools() {
  const runner = createCommandRunner();
  const directory = await mkdtemp(path.join(tmpdir(), "notlost-zfs-"));
  const fileSystem = new ZfsFileSystem({ runner, deviceDirectories: [directory] });
  const zfsPort = new RealZfsPort({ runner });
  const created: string[] = [];
  /** Pools the contract creates through the port on a loop device, and the loop devices, by the path losetup gave. */
  const portPools: string[] = [];
  const loopDevices: string[] = [];
  const zpool = (...args: string[]) => runChecked(runner, ["zpool", ...args], { timeoutMs: 120_000 });
  const zfs = (...args: string[]) => runChecked(runner, ["zfs", ...args], { timeoutMs: 60_000 });

  const sparseFile = async (name: string, sizeBytes = POOL_SIZE_BYTES) => {
    const file = path.join(directory, `${name}.img`);
    // `truncate` opens the file for update, so it must exist first; growing it then leaves it sparse.
    await writeFile(file, "", { flag: "wx" });
    await truncate(file, sizeBytes);
    return file;
  };
  const poolGuid = async (name: string) => (await runChecked(runner, ["zpool", "get", "-Hp", "-o", "value", "guid", name])).stdout.trim();

  return {
    fileSystem,
    zfsPort,
    createExportedMirrorPool: async () => {
      const name = newPoolName();
      const files = [await sparseFile(`${name}-a`), await sparseFile(`${name}-b`)];
      await zpool("create", "-O", `mountpoint=${path.join(directory, name)}`, name, "mirror", ...files);
      created.push(name);
      const guid = await poolGuid(name);
      await zpool("export", name);
      return { name, guid };
    },
    /** A mirror on two sparse files, exported, then the second file removed: its side's vdev GUID read from its label first. */
    createExportedMirrorPoolMissingSide: async () => {
      const name = newPoolName();
      const files = [await sparseFile(`${name}-a`), await sparseFile(`${name}-b`)];
      await zpool("create", "-O", `mountpoint=${path.join(directory, name)}`, name, "mirror", ...files);
      created.push(name);
      const guid = await poolGuid(name);
      await zpool("export", name);
      const label = parseZdbLabel((await runChecked(runner, ["zdb", "-l", files[1] ?? ""], { timeoutMs: 60_000 })).stdout);
      if (label === null) throw new Error(`No label on ${files[1]}.`);
      await unlink(files[1] ?? "");
      return { name, guid, absentVdevGuid: label.vdevGuid };
    },
    createExportedPool: async () => {
      const name = newPoolName();
      const file = await sparseFile(name);
      await zpool("create", "-O", `mountpoint=${path.join(directory, name)}`, name, file);
      created.push(name);
      await zfs("create", `${name}/data`);
      await zfs("create", `${name}/data/child`);
      await zfs("create", `${name}/other`);
      // Sparse, so it reserves nothing in the small pool.
      await zfs("create", "-s", "-V", "16M", `${name}/vol`);
      const guid = await poolGuid(name);
      await zpool("export", name);
      return { name, guid };
    },
    createClone: async (snapshot: string, cloneName: string) => {
      await zfs("clone", snapshot, cloneName);
    },
    createSnapshot: async (dataset: string, name: string) => {
      await zfs("snapshot", `${dataset}@${name}`);
    },
    /**
     * A loop device on a sparse file, attached with `--partscan`, with one GPT partition of the ZFS type, by its
     * `/dev/disk/by-partuuid/` link once udev made it. Twice a file vdev's size, so it can replace one.
     */
    blankDevice: async () => {
      const poolName = newPoolName();
      const file = await sparseFile(`${poolName}-disk`, 2 * POOL_SIZE_BYTES);
      const loop = (await runChecked(runner, ["losetup", "--find", "--show", "--partscan", file], { timeoutMs: 60_000 })).stdout.trim();
      if (!LOOP_DEVICE.test(loop)) throw new Error(`losetup attached ${JSON.stringify(loop)}, not a loop device.`);
      loopDevices.push(loop);
      await runChecked(runner, ["sgdisk", "--new=1:0:0", `--typecode=1:${fileSystem.partitionType}`, loop], { timeoutMs: 60_000 });
      await runChecked(runner, ["udevadm", "settle"], { timeoutMs: 120_000 });
      const uuid = (await runChecked(runner, ["lsblk", "-no", "PARTUUID", `${loop}p1`], { timeoutMs: 30_000 })).stdout.trim();
      if (!PARTUUID.test(uuid)) throw new Error(`${loop}p1 has no partition unique id: ${JSON.stringify(uuid)}.`);
      portPools.push(poolName);
      return { device: `/dev/disk/by-partuuid/${uuid}`, poolName };
    },
    cleanup: async () => {
      // A pool a case left on a loop device goes first, or its device can't be detached; a file-backed one may hold a
      // loop device too, once a case attached or replaced one in it. Each name is exactly one this harness gave out;
      // one that was never made or is already destroyed makes the destroy fail, harmlessly.
      for (const name of portPools) {
        await runner.run(["zpool", "destroy", "-f", name], { timeoutMs: 120_000 });
        // ZFS made the default mountpoint `/<name>`; removed only when empty.
        await rmdir(path.join("/", name)).catch(() => undefined);
      }
      for (const name of created) {
        // Exported pools must be imported to be destroyed. Both names are exactly one this harness created.
        await runner.run(["zpool", "import", "-f", "-d", directory, name], { timeoutMs: 120_000 });
        await runner.run(["zpool", "destroy", "-f", name], { timeoutMs: 120_000 });
      }
      for (const loop of loopDevices) await runner.run(["losetup", "--detach", loop], { timeoutMs: 60_000 });
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/**
 * No `labelledDevice`: a file-backed vdev has no `/dev/disk/by-…` path to clear. `blankDevice` is a loop device's
 * partition, when losetup, sgdisk and udevadm are there; otherwise the create and destroy cases are skipped.
 */
export async function realFileSystemHarness(): Promise<FileSystemHarness> {
  const pools = await filePools();
  return {
    port: pools.fileSystem,
    // File-backed vdevs are on no disk: their labels give the layout, and no member.
    listsMembers: false,
    createExportedPool: pools.createExportedPool,
    createExportedMirrorPool: pools.createExportedMirrorPool,
    createExportedMirrorPoolMissingSide: pools.createExportedMirrorPoolMissingSide,
    createSnapshot: pools.createSnapshot,
    createClone: pools.createClone,
    ...(canMakeLoopDevices ? { blankDevice: pools.blankDevice } : {}),
    cleanup: pools.cleanup,
  };
}

export async function realZfsHarness(): Promise<ZfsHarness> {
  const pools = await filePools();
  return {
    port: pools.zfsPort,
    async createImportedPool() {
      const { name, guid } = await pools.createExportedPool();
      await pools.fileSystem.importPool(guid);
      return name;
    },
    async createReadOnlyPool() {
      const { name, guid } = await pools.createExportedPool();
      await pools.fileSystem.importPool(guid, { readOnly: true });
      return name;
    },
    createClone: pools.createClone,
    cleanup: pools.cleanup,
  };
}
