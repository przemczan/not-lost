import { lstat, readdir } from "node:fs/promises";
import type { Dataset } from "@notlost/host";
import { isDiskInUse, type BlockUsage } from "../blockUsage.ts";
import { errorCode } from "../errno.ts";
import { busy, invalidArguments, notAllowed, notFound } from "../failure.ts";
import type { MountEntry } from "../mountinfo.ts";
import type { PoolUse } from "../poolUse.ts";
import type { KnownDataset, TargetGuard } from "../targets.ts";

export interface DatasetTargetGuardOptions {
  readonly guard: TargetGuard;
  readonly blockUsage: BlockUsage;
  readonly poolUse: PoolUse;
}

/**
 * The checks of a dataset or zvol a destructive operation names (platform 0016), run under the pool's lock just
 * before the host command: a known dataset, not its pool's root dataset, the pool not used by a run or a file stream,
 * and nothing in its tree mounted elsewhere than its own mountpoint or in use as a block device.
 */
export class DatasetTargetGuard {
  private readonly options: DatasetTargetGuardOptions;

  constructor(options: DatasetTargetGuardOptions) {
    this.options = options;
  }

  /**
   * A [known dataset](helper-spec) on a pool not imported read-only (`pool-read-only`) that isn't the root dataset
   * (`root-dataset`). `Busy` while the pool has a run or a file stream; `target-in-use` when it or anything below it is
   * mounted elsewhere or a zvol below it is in use.
   */
  async datasetTarget(name: string): Promise<KnownDataset> {
    const known = await this.options.guard.knownDataset(name, { write: true });
    if (parentOf(name) === null) {
      throw notAllowed(`${name} is the pool's root dataset: only destroying the pool removes it.`, "root-dataset");
    }
    if (this.options.poolUse.isUsed(known.pool.name)) throw busy(`Pool ${known.pool.name} is in use.`);
    await this.refuseTreeInUse(known);
    return known;
  }

  /** As `datasetTarget`, for `dataset.destroy`: a zvol is refused (`InvalidArguments`), as `zvol.destroy` takes it. */
  async filesystemTarget(name: string): Promise<KnownDataset> {
    const known = await this.datasetTarget(name);
    if (known.dataset.type !== "filesystem") throw invalidArguments(`${name} is a zvol, not a dataset.`);
    return known;
  }

  /** As `datasetTarget`, for the `zvol.*` operations: a filesystem is refused (`not-a-zvol`). */
  async zvolTarget(name: string): Promise<KnownDataset> {
    const known = await this.datasetTarget(name);
    if (known.dataset.type !== "zvol") throw notAllowed(`${name} is a filesystem, not a zvol.`, "not-a-zvol");
    return known;
  }

  /**
   * Refuses the folder a dataset would mount on when it is a mount point already (`target-in-use`) or holds anything
   * (`folder-not-empty`). A missing folder or an empty one is fine: ZFS mounts over it.
   */
  async refuseOccupiedFolder(folder: string): Promise<void> {
    if ((await this.options.blockUsage.mounts()).some((entry) => entry.mountPoint === folder)) {
      throw notAllowed(`Something is already mounted at ${folder}.`, "target-in-use");
    }
    const stats = await lstat(folder).catch((error: unknown) => {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    });
    if (stats === null) return;
    if (!stats.isDirectory()) throw notAllowed(`Something other than a folder is already there: ${folder}`, "folder-not-empty");
    if ((await readdir(folder)).length > 0) throw notAllowed(`A folder with files is already there: ${folder}`, "folder-not-empty");
  }

  /**
   * `target-in-use` when the dataset or anything below it is mounted elsewhere than its own mountpoint, or a zvol below
   * it is in use. Without `datasetTarget`'s root and Busy checks, for a mountpoint change, which the root may have.
   */
  async refuseTreeInUse({ dataset: { name }, datasets }: KnownDataset): Promise<void> {
    const tree = new Map(datasets.filter((dataset) => isInTree(dataset.name, name)).map((dataset) => [dataset.name, dataset]));
    const elsewhere = (await this.options.blockUsage.mounts()).find((entry) => isMountedElsewhere(entry, tree));
    if (elsewhere !== undefined) {
      throw notAllowed(`${elsewhere.source} is mounted at ${elsewhere.mountPoint}, outside its own mountpoint.`, "target-in-use");
    }
    for (const zvol of tree.values()) {
      if (zvol.type !== "zvol") continue;
      const use = await this.options.blockUsage.zvolUse(zvol.name);
      if (use === null || !isDiskInUse(use)) continue;
      const uses = [
        ...use.mounted.map((device) => `${device} is mounted`),
        ...use.inSwap.map((device) => `${device} is in swap`),
        ...use.held.map((device) => `${device} has holders`),
      ];
      throw notAllowed(`Zvol ${zvol.name} is in use: ${uses.join(", ")}.`, "target-in-use");
    }
  }
}

/**
 * A ZFS mount of a dataset in the tree, or of a snapshot of one, anywhere but its own mountpoint (a snapshot's is
 * `<mountpoint>/.zfs/snapshot/<name>`, where ZFS mounts it on access). A bind mount keeps the dataset as its source.
 */
function isMountedElsewhere(entry: MountEntry, tree: ReadonlyMap<string, Dataset>): boolean {
  if (entry.fileSystemType !== "zfs") return false;
  const at = entry.source.indexOf("@");
  const dataset = tree.get(at === -1 ? entry.source : entry.source.slice(0, at));
  if (dataset === undefined) return false;
  const own =
    dataset.mountpoint === null
      ? null
      : at === -1
        ? dataset.mountpoint
        : childFolder(`${childFolder(dataset.mountpoint, ".zfs")}/snapshot`, entry.source.slice(at + 1));
  return entry.mountPoint !== own;
}

/** `pool/a/b` is `pool/a`'s; a pool's root dataset has no parent. */
export function parentOf(dataset: string): string | null {
  const slash = dataset.lastIndexOf("/");
  return slash === -1 ? null : dataset.slice(0, slash);
}

/** Whether `dataset` is `root` or below it. */
export function isInTree(dataset: string, root: string): boolean {
  return dataset === root || dataset.startsWith(`${root}/`);
}

function childFolder(folder: string, leaf: string): string {
  return folder.endsWith("/") ? `${folder}${leaf}` : `${folder}/${leaf}`;
}

/** The folder a dataset with an inherited mountpoint mounts on: its parent's mountpoint and its own last name. */
export function inheritedFolder(parentMountpoint: string | null, dataset: string): string | null {
  return parentMountpoint === null ? null : childFolder(parentMountpoint, dataset.slice(dataset.lastIndexOf("/") + 1));
}

/** The filesystem a new dataset goes in: listed, and not a zvol. `NotFound` otherwise. */
export function requireFilesystemParent(datasets: readonly Dataset[], dataset: string): Dataset {
  const parentName = parentOf(dataset);
  const parent = parentName === null ? undefined : datasets.find((candidate) => candidate.name === parentName);
  if (parent === undefined || parent.type !== "filesystem") throw notFound(`No filesystem ${parentName ?? dataset} to hold ${dataset}.`);
  return parent;
}
