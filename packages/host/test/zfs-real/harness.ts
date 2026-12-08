import { randomBytes } from "node:crypto";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FileSystemHarness } from "../../src/contract/fileSystem.contract.ts";
import type { ZfsHarness } from "../../src/contract/zfs.contract.ts";
import { runChecked, createCommandRunner } from "../../src/real/runner.ts";
import { RealZfsPort } from "../../src/real/zfs.ts";
import { ZfsFileSystem } from "../../src/real/zfsFileSystem.ts";

const POOL_PREFIX = "notlost-test-";
const POOL_SIZE_BYTES = 128 * 1024 * 1024;

const newPoolName = () => `${POOL_PREFIX}${randomBytes(4).toString("hex")}`;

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
  const zpool = (...args: string[]) => runChecked(runner, ["zpool", ...args], { timeoutMs: 120_000 });
  const zfs = (...args: string[]) => runChecked(runner, ["zfs", ...args], { timeoutMs: 60_000 });

  const sparseFile = async (name: string) => {
    const file = path.join(directory, `${name}.img`);
    // `truncate` opens the file for update, so it must exist first; growing it then leaves it sparse.
    await writeFile(file, "", { flag: "wx" });
    await truncate(file, POOL_SIZE_BYTES);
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
    cleanup: async () => {
      for (const name of created) {
        // Exported pools must be imported to be destroyed. Both names are exactly one this harness created.
        await runner.run(["zpool", "import", "-f", "-d", directory, name], { timeoutMs: 120_000 });
        await runner.run(["zpool", "destroy", "-f", name], { timeoutMs: 120_000 });
      }
      await rm(directory, { recursive: true, force: true });
    },
  };
}

/** No `labelledDevice`: a file-backed vdev has no `/dev/disk/by-…` path to clear. */
export async function realFileSystemHarness(): Promise<FileSystemHarness> {
  const pools = await filePools();
  return {
    port: pools.fileSystem,
    // File-backed vdevs are on no disk: their labels give the layout, and no member.
    listsMembers: false,
    createExportedPool: pools.createExportedPool,
    createExportedMirrorPool: pools.createExportedMirrorPool,
    createSnapshot: pools.createSnapshot,
    createClone: pools.createClone,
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
    createClone: pools.createClone,
    cleanup: pools.cleanup,
  };
}
