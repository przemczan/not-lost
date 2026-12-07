import type { DiskRow } from "@notlost/core";
import { HelperError } from "../../helper/index.ts";
import { toDiskError } from "./errors.ts";
import type { WakeEnv } from "./operations.ts";
import type { ImportedPool } from "./presence.ts";
import { findDisk } from "./recognition.ts";
import { DiskError, type AwakeDisk } from "./types.ts";

export interface WakeResult extends AwakeDisk {
  readonly busId: string;
  readonly pool: ImportedPool;
}

export interface WakeOptions {
  /** Imports with force: the user confirmed the pool is not in use elsewhere (devices 0003). */
  readonly force: boolean;
}

/**
 * Wakes a disk (devices 0002): find it, bind it, wait for its pool to be importable, import it and mount its own
 * datasets. It saves nothing; a failure is a `DiskError` and the disk stays as far along as it got.
 */
export async function performWake(env: WakeEnv, disk: DiskRow, { force }: WakeOptions): Promise<WakeResult> {
  const poolGuid = disk.poolGuid;
  if (poolGuid === null) throw new DiskError("failed", "The disk has no pool.");
  env.step("finding");
  const [{ devices }, { pools: imported }] = await Promise.all([
    env.helper.call("usb.list", {}),
    env.helper.call("zpool.listImported", {}),
  ]);
  const found = findDisk(disk, devices);
  if (found.kind === "ambiguous") throw new DiskError("which-disk", "Several USB disks fit this disk. Pick the one that is it.");
  if (found.kind === "notFound") throw new DiskError("not-found", "The disk is not plugged in.");

  if (!imported.some((pool) => pool.guid === poolGuid)) {
    if (!found.device.bound) {
      env.step("powering-on");
      await bind(env, found.busId);
    }
    env.step("waiting-for-pool");
    await waitForPool(env, poolGuid, force);
    env.step("importing");
    await importPool(env, poolGuid, force);
  }
  env.step("mounting");
  return mountOwnDatasets(env, poolGuid, found.busId);
}

async function bind(env: WakeEnv, busId: string): Promise<void> {
  try {
    await env.mutate(() => env.helper.call("usb.bind", { busId }));
  } catch (error) {
    if (error instanceof HelperError && error.code === "NotFound")
      throw new DiskError("not-found", "The disk is not plugged in.", { cause: error });
    throw error;
  }
}

/** Polls the importable pools, the one scan that may spin the disk up, until the GUID is listed. */
async function waitForPool(env: WakeEnv, poolGuid: string, force: boolean): Promise<void> {
  const startedAt = env.clock().getTime();
  for (;;) {
    const { pools } = await env.helper.call("zpool.listImportable", {});
    const pool = pools.find((candidate) => candidate.guid === poolGuid);
    if (pool !== undefined) {
      if (pool.heldElsewhere && !force) {
        throw new DiskError("pool-in-use-elsewhere", `Pool ${pool.name} was last used by another system and is not imported.`);
      }
      return;
    }
    const waited = env.clock().getTime() - startedAt;
    if (waited >= env.timings.wakeLimitMs) throw new DiskError("not-ready", "The disk is not ready.");
    await env.delay(Math.min(env.timings.wakePollMs, env.timings.wakeLimitMs - waited));
  }
}

async function importPool(env: WakeEnv, guid: string, force: boolean): Promise<void> {
  try {
    await env.mutate(() => env.helper.call(force ? "zpool.importForce" : "zpool.import", { guid }));
  } catch (error) {
    throw toDiskError(error);
  }
}

async function mountOwnDatasets(env: WakeEnv, poolGuid: string, busId: string): Promise<WakeResult> {
  const { pools } = await env.helper.call("zpool.listImported", {});
  const pool = pools.find((candidate) => candidate.guid === poolGuid);
  if (pool === undefined) throw new DiskError("failed", "The pool is not imported.");
  const { datasets: all } = await env.helper.call("zfs.listDatasets", { pool: pool.name });
  const datasets = all.filter((dataset) => dataset.name === pool.name || dataset.name.startsWith(`${pool.name}/`));
  const locked = datasets.some((dataset) => dataset.encrypted);
  const toMount = datasets
    .filter((dataset) => !dataset.mounted && dataset.canMount === "on" && !dataset.encrypted)
    .toSorted((a, b) => depth(a.name) - depth(b.name));
  for (const dataset of toMount) await env.mutate(() => env.helper.call("zfs.mount", { dataset: dataset.name }));
  return { poolName: pool.name, poolGuid, locked, busId, pool };
}

/** Parents before children: a child mounts inside its parent. */
export function depth(dataset: string): number {
  return dataset.split("/").length;
}
