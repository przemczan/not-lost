import { CommandFailed, PoolInUseElsewhere, ZfsOperationFailed } from "../errors.ts";
import {
  HOLD_TAG,
  type DestroySnapshotResult,
  type DestroySnapshotsOutcome,
  type ImportablePool,
  type ImportedPool,
  type Dataset,
  type DatasetSnapshot,
  type Snapshot,
  type SnapshotHold,
  type ZfsPort,
  type ZfsVersion,
} from "../ports/zfs.ts";
import {
  DATASET_COLUMNS,
  DATASET_TYPES,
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
    return parseDatasets(await this.execute(["zfs", "list", "-Hp", "-r", "-t", DATASET_TYPES, "-o", DATASET_COLUMNS, pool]));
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

  async createSnapshot(dataset: string, name: string, { label }: { readonly label?: string } = {}): Promise<void> {
    const labelArgs = label ? ["-o", `notlost:label=${label}`] : [];
    await this.execute(["zfs", "snapshot", "-r", ...labelArgs, `${dataset}@${name}`]);
  }

  async destroySnapshots(targets: readonly DatasetSnapshot[], { dryRun }: { readonly dryRun: boolean }): Promise<DestroySnapshotsOutcome> {
    const results: DestroySnapshotResult[] = [];
    // One command per target, never `-r` or `-R`, so each failure carries its own ZFS message.
    for (const { dataset, name } of targets) {
      const argv = ["zfs", "destroy", ...(dryRun ? ["-nvp"] : []), `${dataset}@${name}`];
      try {
        const output = await this.execute(argv);
        const plan = dryRun ? parseDestroyPlan(output) : { candidates: [], reclaimBytes: 0 };
        results.push({ dataset, name, ok: true, message: null, reason: null, ...plan });
      } catch (error) {
        const failure = toZfsError(error);
        if (!(failure instanceof ZfsOperationFailed)) throw failure;
        results.push({ dataset, name, ok: false, message: failure.message, reason: failure.reason, candidates: [], reclaimBytes: 0 });
      }
    }
    if (!dryRun) return { results, totalReclaimBytes: null };
    const passedByDataset = new Map<string, string[]>();
    for (const result of results) {
      if (result.ok) passedByDataset.set(result.dataset, [...(passedByDataset.get(result.dataset) ?? []), result.name]);
    }
    if (passedByDataset.size === 0) return { results, totalReclaimBytes: null };
    // One combined dry run per dataset of the names that passed: its reclaim counts the blocks adjacent snapshots
    // share. Datasets share no blocks, so the sum over them is exact.
    let totalReclaimBytes = 0;
    for (const [dataset, names] of passedByDataset) {
      totalReclaimBytes += parseDestroyReclaim(await this.execute(["zfs", "destroy", "-nvp", `${dataset}@${names.join(",")}`]));
    }
    return { results, totalReclaimBytes };
  }

  async hold(dataset: string, name: string): Promise<void> {
    await this.execute(["zfs", "hold", HOLD_TAG, `${dataset}@${name}`]);
  }

  async release(dataset: string, name: string): Promise<void> {
    await this.execute(["zfs", "release", HOLD_TAG, `${dataset}@${name}`]);
  }

  async listHolds(dataset: string, name: string): Promise<SnapshotHold[]> {
    return parseHolds(await this.execute(["zfs", "holds", "-H", `${dataset}@${name}`]));
  }
}
