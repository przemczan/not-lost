import { ZfsOperationFailed } from "../errors.ts";
import {
  HOLD_TAG,
  type DestroySnapshotResult,
  type DestroySnapshotsOutcome,
  type DatasetSnapshot,
  type Snapshot,
  type SnapshotHold,
  type ZfsPort,
  type ZfsVersion,
} from "../ports/zfs.ts";
import { SNAPSHOT_COLUMNS, parseDestroyPlan, parseDestroyReclaim, parseHolds, parseSnapshots, parseZfsVersion } from "./parse/zfs.ts";
import type { CommandRunner } from "./runner.ts";
import { executeZfs, toZfsError, type ZfsHostOptions } from "./zfsCommand.ts";

/** What only ZFS has: `zfs version`, snapshots and holds. Pools, datasets and mounting are `ZfsFileSystem`'s. */
export class RealZfsPort implements ZfsPort {
  private readonly runner: CommandRunner;

  constructor({ runner }: ZfsHostOptions) {
    this.runner = runner;
  }

  private execute(argv: readonly string[]): Promise<string> {
    return executeZfs(this.runner, argv);
  }

  async version(): Promise<ZfsVersion> {
    return parseZfsVersion(await this.execute(["zfs", "version"]));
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
