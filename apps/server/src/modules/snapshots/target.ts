import { posix } from "node:path";
import { isWithin, type PoolDataset } from "./listing.ts";

/** Why a snapshot target was chosen. v1 has only a job's run; a whole-disk or manual source adds a member here. */
export type SnapshotTargetSource = "job";

/**
 * What a snapshot covers (snapshots 0005): one dataset, always taken recursively over the datasets below it, and why.
 * Taking, pruning and listing take its dataset, never a job.
 */
export interface SnapshotTarget {
  /** The full ZFS name. */
  readonly dataset: string;
  readonly source: SnapshotTargetSource;
}

/** A path's parts, `/` and `.` resolved. */
const partsOf = (path: string): string[] =>
  posix
    .resolve("/", path)
    .split("/")
    .filter((part) => part !== "");

/** Whether `inner` is `outer` or below it, by path parts, never as a text prefix. */
function contains(outer: readonly string[], inner: readonly string[]): boolean {
  return outer.length <= inner.length && outer.every((part, i) => part === inner[i]);
}

/** A dataset that holds files on disk now: a mounted filesystem that may mount, with a mountpoint. */
const holdsFiles = (dataset: PoolDataset): dataset is PoolDataset & { readonly mountpoint: string } =>
  dataset.type === "filesystem" && dataset.mounted && dataset.canMount !== "off" && dataset.mountpoint !== null;

/**
 * A job's target (snapshots 0005): the deepest mounted filesystem whose mountpoint contains
 * `<root dataset's mountpoint>/<destination>`, from `zfs list` of the pool after the copy. A destination in the root
 * dataset's own folders gives the root. Null when no mounted dataset holds it.
 */
export function resolveJobTarget(datasets: readonly PoolDataset[], pool: string, destinationPath: string): SnapshotTarget | null {
  const root = datasets.find((dataset) => dataset.name === pool);
  if (root === undefined || root.mountpoint === null) return null;
  const destination = partsOf(posix.join(root.mountpoint, destinationPath));
  let holder: { readonly name: string; readonly depth: number } | null = null;
  for (const dataset of datasets) {
    if (!holdsFiles(dataset)) continue;
    const mountpoint = partsOf(dataset.mountpoint);
    if (!contains(mountpoint, destination)) continue;
    if (holder === null || mountpoint.length > holder.depth) holder = { name: dataset.name, depth: mountpoint.length };
  }
  return holder === null ? null : { dataset: holder.name, source: "job" };
}

/** A sync job, by its id and name, with the folder it copies into. */
export interface JobDestination {
  readonly id: string;
  readonly name: string;
  readonly destinationPath: string;
}

/**
 * For each dataset, the jobs whose folder falls in it or below it, where a run would work each job's target out now
 * (devices 0008): a rename, a destroy or a property change warns about them.
 */
export function jobsCopyingInto(
  jobs: readonly JobDestination[],
  datasets: readonly PoolDataset[],
  pool: string,
): (dataset: string) => { id: string; name: string }[] {
  const targets = jobs.map((job) => ({
    job: { id: job.id, name: job.name },
    dataset: resolveJobTarget(datasets, pool, job.destinationPath)?.dataset ?? null,
  }));
  return (dataset) => targets.filter((target) => target.dataset !== null && isWithin(target.dataset, dataset)).map((target) => target.job);
}
