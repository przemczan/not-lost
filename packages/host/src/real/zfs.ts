import { CommandFailed, PoolInUseElsewhere, ZfsOperationFailed } from "../errors.ts";
import {
  HOLD_TAG,
  type DestroySnapshotResult,
  type DestroySnapshotsOutcome,
  type ImportablePool,
  type ImportedPool,
  type Dataset,
  type Snapshot,
  type SnapshotHold,
  type ZfsPort,
  type ZfsVersion,
} from "../ports/zfs.ts";
import {
  DATASET_COLUMNS,
  SNAPSHOT_COLUMNS,
  parseDatasets,
  parseDestroyPlan,
  parseDestroyReclaim,
  parseHolds,
  parseSnapshots,
  parseZfsVersion,
} from "./parse/zfs.ts";
import { classifyZfsFailure, zfsFailureMessage } from "./parse/zfsErrors.ts";
import { ZPOOL_LIST_COLUMNS, parseImportablePools, parseImportedPools, parsePoolStatusVdevs } from "./parse/zpool.ts";
import { resolveParentDisks, type BlockDeviceLocations } from "./blockDevices.ts";
import { runChecked, type CommandRunner } from "./runner.ts";
import { ZFS_POOL_TIMEOUT_MS, ZFS_QUICK_TIMEOUT_MS } from "./timeouts.ts";

export interface RealZfsPortOptions {
  readonly runner: CommandRunner;
  /** Passed to `zpool import` as `-d`. Empty (the default) scans the system's own device directories. File-backed test pools need it. */
  readonly deviceDirectories?: readonly string[];
  /** Where vdev names are resolved to disks. Tests point it at a temporary tree. */
  readonly blockDevices?: BlockDeviceLocations;
}

export function toZfsError(error: unknown): unknown {
  if (!(error instanceof CommandFailed)) return error;
  const message = zfsFailureMessage(error.stderr);
  const reason = classifyZfsFailure(error.stderr);
  return reason === "in-use-elsewhere"
    ? new PoolInUseElsewhere(message, { cause: error })
    : new ZfsOperationFailed(reason, message, { cause: error });
}

export class RealZfsPort implements ZfsPort {
  private readonly runner: CommandRunner;
  private readonly deviceDirectories: readonly string[];
  private readonly blockDevices: BlockDeviceLocations;

  constructor({ runner, deviceDirectories = [], blockDevices = {} }: RealZfsPortOptions) {
    this.blockDevices = blockDevices;
    this.runner = runner;
    this.deviceDirectories = deviceDirectories;
  }

  private async execute(argv: readonly string[], timeoutMs = ZFS_QUICK_TIMEOUT_MS): Promise<string> {
    try {
      return (await runChecked(this.runner, argv, { timeoutMs })).stdout;
    } catch (error) {
      throw toZfsError(error);
    }
  }

  private searchArgs(): string[] {
    return this.deviceDirectories.flatMap((directory) => ["-d", directory]);
  }

  async version(): Promise<ZfsVersion> {
    return parseZfsVersion(await this.execute(["zfs", "version"]));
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
    return parseDatasets(await this.execute(["zfs", "list", "-Hp", "-r", "-t", "filesystem", "-o", DATASET_COLUMNS, pool]));
  }

  async mountDataset(name: string): Promise<void> {
    await this.execute(["zfs", "mount", name]);
  }

  async unmountDataset(name: string): Promise<void> {
    await this.execute(["zfs", "unmount", name]);
  }

  async listSnapshots(pool: string): Promise<Snapshot[]> {
    const argv = ["zfs", "list", "-Hp", "-t", "snapshot", "-r", "-o", SNAPSHOT_COLUMNS, "-s", "creation", pool];
    return parseSnapshots(await this.execute(argv));
  }

  async createSnapshot(pool: string, name: string, { label }: { readonly label?: string } = {}): Promise<void> {
    const labelArgs = label ? ["-o", `notlost:label=${label}`] : [];
    await this.execute(["zfs", "snapshot", "-r", ...labelArgs, `${pool}@${name}`]);
  }

  async destroySnapshots(
    pool: string,
    names: readonly string[],
    { dryRun }: { readonly dryRun: boolean },
  ): Promise<DestroySnapshotsOutcome> {
    const results: DestroySnapshotResult[] = [];
    // One command per snapshot, so each failure carries its own ZFS message.
    for (const name of names) {
      const argv = ["zfs", "destroy", ...(dryRun ? ["-nvp"] : []), "-r", `${pool}@${name}`];
      try {
        const output = await this.execute(argv);
        const plan = dryRun ? parseDestroyPlan(output) : { candidates: [], reclaimBytes: 0 };
        results.push({ name, ok: true, message: null, reason: null, ...plan });
      } catch (error) {
        const failure = toZfsError(error);
        if (!(failure instanceof ZfsOperationFailed)) throw failure;
        results.push({ name, ok: false, message: failure.message, reason: failure.reason, candidates: [], reclaimBytes: 0 });
      }
    }
    const passed = results.filter((result) => result.ok).map((result) => result.name);
    if (!dryRun || passed.length === 0) return { results, totalReclaimBytes: null };
    // One combined dry run of the names that passed: its reclaim counts the blocks adjacent snapshots share.
    const combined = await this.execute(["zfs", "destroy", "-nvp", "-r", `${pool}@${passed.join(",")}`]);
    return { results, totalReclaimBytes: parseDestroyReclaim(combined) };
  }

  async hold(pool: string, name: string): Promise<void> {
    await this.execute(["zfs", "hold", "-r", HOLD_TAG, `${pool}@${name}`]);
  }

  async release(pool: string, name: string): Promise<void> {
    await this.execute(["zfs", "release", "-r", HOLD_TAG, `${pool}@${name}`]);
  }

  async listHolds(pool: string, name: string): Promise<SnapshotHold[]> {
    return parseHolds(await this.execute(["zfs", "holds", "-H", "-r", `${pool}@${name}`]));
  }
}
