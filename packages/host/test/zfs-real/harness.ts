import { randomBytes } from "node:crypto";
import { mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ZfsHarness } from "../../src/contract/zfs.contract.ts";
import { runChecked, createCommandRunner } from "../../src/real/runner.ts";
import { RealZfsPort } from "../../src/real/zfs.ts";

const POOL_PREFIX = "notlost-test-";
const POOL_SIZE_BYTES = 128 * 1024 * 1024;

/**
 * Real pools on sparse files in a fresh directory. Cleanup destroys only the pools this harness created, by exact name,
 * and removes only its own directory.
 */
export async function realZfsHarness(): Promise<ZfsHarness> {
  const runner = createCommandRunner();
  const directory = await mkdtemp(path.join(tmpdir(), "notlost-zfs-"));
  const port = new RealZfsPort({ runner, deviceDirectories: [directory] });
  const created: string[] = [];
  const zpool = (...args: string[]) => runChecked(runner, ["zpool", ...args], { timeoutMs: 120_000 });
  const zfs = (...args: string[]) => runChecked(runner, ["zfs", ...args], { timeoutMs: 60_000 });

  return {
    port,
    async createExportedPool() {
      const name = `${POOL_PREFIX}${randomBytes(4).toString("hex")}`;
      const file = path.join(directory, `${name}.img`);
      // `truncate` opens the file for update, so it must exist first; growing it then leaves it sparse.
      await writeFile(file, "", { flag: "wx" });
      await truncate(file, POOL_SIZE_BYTES);
      await zpool("create", "-O", `mountpoint=${path.join(directory, name)}`, name, file);
      created.push(name);
      await zfs("create", `${name}/data`);
      await zfs("create", `${name}/data/child`);
      await zfs("create", `${name}/other`);
      // Sparse, so it reserves nothing in the small pool.
      await zfs("create", "-s", "-V", "16M", `${name}/vol`);
      const guid = (await runChecked(runner, ["zpool", "get", "-Hp", "-o", "value", "guid", name])).stdout.trim();
      await zpool("export", name);
      return { name, guid };
    },
    async createClone(snapshot, cloneName) {
      await zfs("clone", snapshot, cloneName);
    },
    async cleanup() {
      for (const name of created) {
        // Exported pools must be imported to be destroyed. Both names are exactly one this harness created.
        await runner.run(["zpool", "import", "-f", "-d", directory, name], { timeoutMs: 120_000 });
        await runner.run(["zpool", "destroy", "-f", name], { timeoutMs: 120_000 });
      }
      await rm(directory, { recursive: true, force: true });
    },
  };
}
