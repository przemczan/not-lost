import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Dataset } from "@notlost/host";
import type { HelperContext } from "../context.ts";
import { errorCode } from "../errno.ts";
import { notAllowed, notFound } from "../failure.ts";
import { assertSafeRelativePath } from "./safeOpen.ts";

export interface FileTarget {
  readonly pool: string;
  readonly view: "live" | { readonly snapshot: string };
  readonly path: string;
}

export interface ResolvedTarget {
  readonly pool: string;
  /** The real path of the deepest mounted dataset's view root, or null when that dataset has no such snapshot. */
  readonly root: string | null;
  /** The path below `root`. */
  readonly components: readonly string[];
  /** The last component of the whole path, "" for the view root. */
  readonly name: string;
}

interface Mounted {
  readonly mountpoint: string;
  /** Where the dataset sits in the view: `[]` for the pool's root dataset. */
  readonly position: readonly string[];
}

const SNAPSHOT_DIRECTORY = join(".zfs", "snapshot");

function mountedDatasets(datasets: readonly Dataset[], pool: string): Mounted[] {
  const browsable = datasets.filter((dataset) => dataset.mounted && dataset.mountpoint !== null && isAbsolute(dataset.mountpoint));
  const rootDataset = browsable.find((dataset) => dataset.name === pool);
  if (rootDataset?.mountpoint == null) throw notFound(`Pool ${pool} has no mounted root dataset.`);
  const rootMountpoint = resolve(rootDataset.mountpoint);
  const mounted: Mounted[] = [];
  for (const dataset of browsable) {
    const relation = relative(rootMountpoint, resolve(dataset.mountpoint ?? ""));
    if (relation === ".." || relation.startsWith(`..${sep}`) || isAbsolute(relation)) continue;
    mounted.push({ mountpoint: resolve(dataset.mountpoint ?? ""), position: relation === "" ? [] : relation.split(sep) });
  }
  return mounted;
}

function isPrefix(prefix: readonly string[], components: readonly string[]): boolean {
  return prefix.length <= components.length && prefix.every((part, index) => part === components[index]);
}

/** Checks the guard, the encryption and snapshot rules, then maps the path to the deepest mounted dataset (browse 0005). */
export async function resolveTarget(context: HelperContext, target: FileTarget): Promise<ResolvedTarget> {
  const components = assertSafeRelativePath(target.path);
  await context.guard.knownImportedPool(target.pool);
  const datasets = await context.ports.zfs.listDatasets(target.pool);
  if (datasets.some((dataset) => dataset.encrypted)) throw notAllowed(`Pool ${target.pool} is locked: it has encrypted datasets.`);
  const { view } = target;
  if (view !== "live") {
    const snapshots = await context.ports.zfs.listSnapshots(target.pool);
    if (!snapshots.some((snapshot) => snapshot.name === view.snapshot)) {
      throw notFound(`Pool ${target.pool} has no snapshot ${view.snapshot}.`);
    }
  }
  const deepest = mountedDatasets(datasets, target.pool)
    .filter((mounted) => isPrefix(mounted.position, components))
    .reduce((best, candidate) => (candidate.position.length > best.position.length ? candidate : best));
  const base = view === "live" ? deepest.mountpoint : join(deepest.mountpoint, SNAPSHOT_DIRECTORY, view.snapshot);
  return {
    pool: target.pool,
    root: await realRoot(base, view !== "live"),
    components: components.slice(deepest.position.length),
    name: components.at(-1) ?? "",
  };
}

async function realRoot(base: string, missingMeansEmpty: boolean): Promise<string | null> {
  try {
    return await realpath(base);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      if (missingMeansEmpty) return null;
      throw notFound("The dataset is not available.");
    }
    throw error;
  }
}
