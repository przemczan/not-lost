import {
  assertDeviceRef,
  type Dataset,
  type DeviceRef,
  type FileSystemPort,
  type ImportablePool,
  type ImportedPool,
} from "../ports/fileSystem.ts";
import { ZFS_PARTITION_TYPE } from "../ports/zfs.ts";
import { resolveParentDisks, type BlockDeviceLocations } from "./blockDevices.ts";
import { DATASET_COLUMNS, DATASET_TYPES, parseDatasets } from "./parse/zfs.ts";
import { ZPOOL_LIST_COLUMNS, parseImportablePools, parseImportedPools, parsePoolStatusVdevs } from "./parse/zpool.ts";
import type { CommandRunner } from "./runner.ts";
import { ZFS_POOL_TIMEOUT_MS, ZFS_QUICK_TIMEOUT_MS } from "./timeouts.ts";
import { executeZfs, type ZfsHostOptions } from "./zfsCommand.ts";

/** `FileSystemPort` on OpenZFS: the `zpool` commands, and `zfs` for datasets and mounting. */
export class ZfsFileSystem implements FileSystemPort {
  readonly partitionType = ZFS_PARTITION_TYPE;
  private readonly runner: CommandRunner;
  private readonly deviceDirectories: readonly string[];
  private readonly blockDevices: BlockDeviceLocations;

  constructor({ runner, deviceDirectories = [], blockDevices = {} }: ZfsHostOptions) {
    this.runner = runner;
    this.deviceDirectories = deviceDirectories;
    this.blockDevices = blockDevices;
  }

  private execute(argv: readonly string[], timeoutMs = ZFS_QUICK_TIMEOUT_MS): Promise<string> {
    return executeZfs(this.runner, argv, timeoutMs);
  }

  private searchArgs(): string[] {
    return this.deviceDirectories.flatMap((directory) => ["-d", directory]);
  }

  async listImportablePools(): Promise<ImportablePool[]> {
    const parsed = parseImportablePools(await this.execute(["zpool", "import", ...this.searchArgs()], ZFS_POOL_TIMEOUT_MS));
    const pools: ImportablePool[] = [];
    for (const { vdevs, ...pool } of parsed) pools.push({ ...pool, devices: await resolveParentDisks(vdevs, this.blockDevices) });
    return pools;
  }

  async listImportedPools(): Promise<ImportedPool[]> {
    const listed = parseImportedPools(await this.execute(["zpool", "list", "-Hp", "-o", ZPOOL_LIST_COLUMNS]));
    if (listed.length === 0) return [];
    // One status of every pool: the helper's target checks list the imported pools often, and a pool exported since
    // the list just has no block, so it gets no devices instead of failing the whole listing.
    const vdevsByPool = parsePoolStatusVdevs(await this.execute(["zpool", "status", "-P", "-L"]));
    const pools: ImportedPool[] = [];
    for (const pool of listed) {
      pools.push({ ...pool, devices: await resolveParentDisks(vdevsByPool.get(pool.name) ?? [], this.blockDevices) });
    }
    return pools;
  }

  async importPool(guid: string, { force = false }: { readonly force?: boolean } = {}): Promise<void> {
    await this.execute(["zpool", "import", ...(force ? ["-f"] : []), ...this.searchArgs(), guid], ZFS_POOL_TIMEOUT_MS);
  }

  async exportPool(pool: string): Promise<void> {
    await this.execute(["zpool", "export", pool], ZFS_POOL_TIMEOUT_MS);
  }

  async listDatasets(pool: string): Promise<Dataset[]> {
    return parseDatasets(await this.execute(["zfs", "list", "-Hp", "-r", "-t", DATASET_TYPES, "-o", DATASET_COLUMNS, pool]));
  }

  async mountDataset(name: string): Promise<void> {
    await this.execute(["zfs", "mount", name]);
  }

  async unmountDataset(name: string): Promise<void> {
    await this.execute(["zfs", "unmount", name]);
  }

  async clearLabels(device: DeviceRef): Promise<void> {
    assertDeviceRef(device);
    await this.execute(["zpool", "labelclear", "-f", device]);
  }
}
