import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Dataset } from "@notlost/host";
import type { HelperContext } from "../context.ts";
import { errorCode } from "../errno.ts";
import { HelperFailure, notAllowed, notFound } from "../failure.ts";
import { assertSafeRelativePath } from "./safeOpen.ts";

export interface FileTarget {
  /** The scope's root: the pool's root dataset for the whole disk, or the chosen dataset (browse 0006). */
  readonly dataset: string;
  readonly view: "live" | { readonly snapshot: string };
  readonly path: string;
}

export interface ResolvedTarget {
  /** The scope's pool, whose use a read marks. */
  readonly pool: string;
  /** The real path of the deepest mounted dataset's view root, or null when that dataset has no such snapshot. */
  readonly root: string | null;
  /** The path below `root`. */
  readonly components: readonly string[];
  /** The last component of the whole path, "" for the view root. */
  readonly name: string;
}

interface Mounted {
  readonly dataset: string;
  readonly mountpoint: string;
  /** Where the dataset sits in the view: `[]` for the scope's root dataset. */
  readonly position: readonly string[];
}

const SNAPSHOT_DIRECTORY = join(".zfs", "snapshot");

const isBrowsable = (dataset: Dataset): dataset is Dataset & { readonly mountpoint: string } =>
  dataset.type === "filesystem" && dataset.mounted && dataset.mountpoint !== null && isAbsolute(dataset.mountpoint);

/** The scope's root and every mounted filesystem below it by name whose mountpoint is inside the root's. */
function mountedDatasets(datasets: readonly Dataset[], scope: Dataset & { readonly mountpoint: string }): Mounted[] {
  const browsable = datasets.filter(
    (dataset) => isBrowsable(dataset) && (dataset.name === scope.name || dataset.name.startsWith(`${scope.name}/`)),
  );
  const rootMountpoint = resolve(scope.mountpoint);
  const mounted: Mounted[] = [];
  for (const dataset of browsable) {
    const relation = relative(rootMountpoint, resolve(dataset.mountpoint ?? ""));
    if (relation === ".." || relation.startsWith(`..${sep}`) || isAbsolute(relation)) continue;
    mounted.push({
      dataset: dataset.name,
      mountpoint: resolve(dataset.mountpoint ?? ""),
      position: relation === "" ? [] : relation.split(sep),
    });
  }
  return mounted;
}

function isPrefix(prefix: readonly string[], components: readonly string[]): boolean {
  return prefix.length <= components.length && prefix.every((part, index) => part === components[index]);
}

/**
 * Checks the guard (a known dataset), the encryption, scope and snapshot rules, then maps the path to the deepest
 * mounted dataset below the scope's root (browse 0005, 0006).
 */
export async function resolveTarget(context: HelperContext, target: FileTarget): Promise<ResolvedTarget> {
  const components = assertSafeRelativePath(target.path);
  const { pool, dataset: scope, datasets } = await context.guard.knownDataset(target.dataset);
  if (datasets.some((dataset) => dataset.encrypted)) throw notAllowed(`Pool ${pool.name} is locked: it has encrypted datasets.`);
  if (scope.type !== "filesystem") throw notAllowed(`Dataset ${scope.name} is a volume: it has no files.`);
  if (!isBrowsable(scope)) throw notAllowed(`Dataset ${scope.name} is not mounted.`);
  const { view } = target;
  const datasetsWithSnapshot = new Set<string>();
  if (view !== "live") {
    const snapshots = await context.ports.zfs.listSnapshots(pool.name);
    for (const snapshot of snapshots) {
      const inScope = snapshot.dataset === scope.name || snapshot.dataset.startsWith(`${scope.name}/`);
      if (inScope && snapshot.name === view.snapshot) datasetsWithSnapshot.add(snapshot.dataset);
    }
    if (datasetsWithSnapshot.size === 0) throw notFound(`Dataset ${scope.name} has no snapshot ${view.snapshot}.`);
  }
  const deepest = mountedDatasets(datasets, scope)
    .filter((mounted) => isPrefix(mounted.position, components))
    .reduce((best, candidate) => (candidate.position.length > best.position.length ? candidate : best));
  const resolved = { pool: pool.name, components: components.slice(deepest.position.length), name: components.at(-1) ?? "" };
  if (view === "live") return { ...resolved, root: await realRoot(deepest.mountpoint) };
  if (!datasetsWithSnapshot.has(deepest.dataset)) return { ...resolved, root: null };
  return { ...resolved, root: await realSnapshotRoot(join(deepest.mountpoint, SNAPSHOT_DIRECTORY, view.snapshot)) };
}

async function realRoot(base: string): Promise<string> {
  try {
    return await realpath(base);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") throw notFound("The dataset is not available.");
    throw error;
  }
}

/** ZFS has the snapshot, so a missing directory is the host's doing, such as `snapdir=disabled` (browse 0001). */
async function realSnapshotRoot(base: string): Promise<string> {
  try {
    return await realpath(base);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new HelperFailure("CommandFailed", `The snapshot directory can't be opened (${reason}). Is the dataset's snapdir disabled?`);
  }
}
