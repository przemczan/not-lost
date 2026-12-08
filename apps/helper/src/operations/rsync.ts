import { lstat, opendir, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { Dataset } from "@notlost/host";
import type { HelperContext } from "../context.ts";
import { errorCode } from "../errno.ts";
import { busy, notAllowed, notFound, type HelperFailure } from "../failure.ts";
import { poolLockKey } from "../locks.ts";
import type { Handlers } from "../types.ts";
import { resolveSmbMount } from "./smb.ts";

/** Whether `candidate` is `base` or below it, by path text alone. */
function isInside(base: string, candidate: string): boolean {
  const path = relative(base, candidate);
  return path === "" || (path !== ".." && !path.startsWith("../") && !isAbsolute(path));
}

const isNoEntry = (error: unknown): boolean => errorCode(error) === "ENOENT";

/** The mount point of a live mount the helper made. */
async function liveMountPoint(context: HelperContext, mountId: string): Promise<string> {
  const mountPoint = resolveSmbMount(context, mountId);
  if (!(await context.ports.smb.isMounted(mountPoint))) throw notFound("The share is not mounted.");
  return mountPoint;
}

async function realPathOrNotFound(path: string, message: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (isNoEntry(error)) throw notFound(message);
    throw error;
  }
}

/** The source directory under the mount: inside it by text and after resolving links, and a real directory. */
async function sourceDirectory(mountPoint: string, sourceSubpath: string): Promise<string> {
  const source = resolve(mountPoint, sourceSubpath);
  if (!isInside(mountPoint, source)) throw notAllowed("The source is outside the mount.");
  let status;
  try {
    status = await lstat(source);
  } catch (error) {
    if (isNoEntry(error)) throw notFound("The source folder does not exist.");
    throw error;
  }
  if (status.isSymbolicLink()) throw notAllowed("The source is a link, not a folder.");
  if (!status.isDirectory()) throw notAllowed("The source is not a folder.");
  const realMountPoint = await realPathOrNotFound(mountPoint, "The share is not mounted.");
  if (!isInside(realMountPoint, await realPathOrNotFound(source, "The source folder does not exist."))) {
    throw notAllowed("The source is outside the mount.");
  }
  return source;
}

/**
 * Mirror deletes what the source lacks, so an empty source (a share that came up empty) would empty the
 * destination. A dry run is refused too, so the user sees the problem before a real run (sync 0004).
 */
async function refuseEmptyMirrorSource(source: string): Promise<void> {
  const directory = await opendir(source);
  try {
    if ((await directory.read()) === null)
      throw notAllowed("The source folder is empty, so mirror would delete everything.", "source-empty");
  } finally {
    await directory.close().catch(() => undefined);
  }
}

const notInside = (): HelperFailure => notAllowed("The destination is not inside a mounted dataset of the pool.");

interface DestinationPlace {
  readonly target: string;
  readonly datasetMountpoint: string;
}

/**
 * `destinationPath` is relative to the pool's root dataset. The dataset that holds the target is the one with the
 * longest mount point containing it; it and every dataset above it on the path must be mounted and not encrypted.
 */
function placeDestination(datasets: readonly Dataset[], pool: string, destinationPath: string): DestinationPlace {
  const root = datasets.find((dataset) => dataset.name === pool);
  if (root === undefined || root.mountpoint === null || !isAbsolute(root.mountpoint)) throw notInside();
  const target = resolve(root.mountpoint, destinationPath);
  if (!isInside(resolve(root.mountpoint), target)) throw notInside();
  const onPath = datasets.filter(
    (dataset) => dataset.mountpoint !== null && isAbsolute(dataset.mountpoint) && isInside(resolve(dataset.mountpoint), target),
  );
  const holder = onPath.toSorted((a, b) => resolve(b.mountpoint ?? "").length - resolve(a.mountpoint ?? "").length)[0];
  if (holder === undefined || holder.mountpoint === null) throw notInside();
  const locked = onPath.find((dataset) => dataset.encrypted);
  if (locked !== undefined) throw notAllowed(`The dataset ${locked.name} is encrypted and locked.`);
  if (!holder.mounted) throw notInside();
  return { target, datasetMountpoint: resolve(holder.mountpoint) };
}

/** The nearest part of `target` that exists must resolve inside the dataset: no link may lead out of it. */
async function refuseLinkEscape(datasetMountpoint: string, target: string): Promise<void> {
  const realMountpoint = await realPathOrNotFound(datasetMountpoint, "The dataset's mount point is missing.");
  for (let path = target; ; path = dirname(path)) {
    try {
      await lstat(path);
    } catch (error) {
      if (isNoEntry(error)) continue;
      throw error;
    }
    let real;
    try {
      real = await realpath(path);
    } catch (error) {
      if (isNoEntry(error)) throw notAllowed("The destination goes through a link that leads nowhere.");
      throw error;
    }
    if (!isInside(realMountpoint, real)) throw notAllowed("The destination leaves the dataset through a link.");
    return;
  }
}

async function destinationDirectory(context: HelperContext, pool: string, destinationPath: string): Promise<string> {
  const { target, datasetMountpoint } = placeDestination(await context.ports.fileSystem.listDatasets(pool), pool, destinationPath);
  await refuseLinkEscape(datasetMountpoint, target);
  return target;
}

export function rsyncHandlers(context: HelperContext): Handlers<"rsync.start" | "rsync.attach" | "rsync.cancel" | "rsync.list"> {
  return {
    "rsync.start": async (args) => {
      const mountPoint = await liveMountPoint(context, args.mountId);
      const source = await sourceDirectory(mountPoint, args.sourceSubpath);
      if (args.mirror) await refuseEmptyMirrorSource(source);
      const pool = await context.guard.writableImportedPool(args.pool);
      // One lock around check and claim, so two starts cannot both pass the "no run on this pool" check.
      return context.locks.run(poolLockKey(pool.guid), async () => {
        const destination = await destinationDirectory(context, pool.name, args.destinationPath);
        if (context.poolUse.usedBy(pool.name).includes("rsync")) throw busy(`A copy to ${pool.name} is already running.`);
        const endUse = context.poolUse.begin(pool.name, "rsync");
        try {
          // Excludes are bound to their option (`--exclude=<pattern>`), so a pattern like `-x` stays a pattern.
          const run = context.ports.rsync.start({
            source,
            destination,
            mirror: args.mirror,
            excludes: args.excludes,
            dryRun: args.dryRun,
          });
          return context.runs.start({ pool: pool.name, destinationPath: args.destinationPath, dryRun: args.dryRun, onEnd: endUse }, run);
        } catch (error) {
          endUse();
          throw error;
        }
      });
    },
    "rsync.attach": async ({ handle }) => {
      const run = context.runs.get(handle);
      if (run === undefined) throw notFound("No such run.");
      return run;
    },
    "rsync.cancel": async ({ handle }) => {
      if (context.runs.get(handle) === undefined) throw notFound("No such run.");
      context.runs.cancel(handle);
      return {};
    },
    "rsync.list": async () => ({ runs: context.runs.list() }),
  };
}
