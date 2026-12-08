import type { HostPoolMember } from "@notlost/contracts";
import type { DiskRow, PoolRow } from "@notlost/core";
import { HelperError } from "../../helper/index.ts";
import { toDiskError } from "./errors.ts";
import type { WakeEnv } from "./operations.ts";
import type { ImportedPool } from "./presence.ts";
import { findDisk, memberOnDevice, type UsbDevice } from "./recognition.ts";
import { DiskError, type AwakePool } from "./types.ts";

export interface PoolWakeEnv extends WakeEnv {
  /**
   * The host's facts of a member on this Disk, read before the import: saved if the stored member's are still unknown,
   * and its partition number refreshed when it changed.
   */
  readonly fillMember: (diskId: string, member: HostPoolMember) => void;
}

/** The Pool to wake and the added Disks it sits on. */
export interface WakeTarget {
  readonly pool: PoolRow;
  readonly disks: readonly DiskRow[];
}

export interface WakeResult extends Omit<AwakePool, "poolId"> {
  /** The port each Disk was found at. */
  readonly ports: readonly { readonly diskId: string; readonly busId: string }[];
  readonly listing: ImportedPool;
}

export interface WakeOptions {
  /** Imports with force: the user confirmed the pool is not in use elsewhere (devices 0003). */
  readonly force: boolean;
}

interface FoundDisk {
  readonly disk: DiskRow;
  readonly busId: string;
  readonly device: UsbDevice;
}

/**
 * Wakes a Pool (devices 0002, 0007): find each of its Disks, bind each one that isn't bound, wait until the Pool's GUID
 * is listed, fill its members' unknown facts, check its layout, import it and mount its own datasets. Only this Pool
 * is imported. It saves nothing itself; a failure is a `DiskError` and the Disks stay as far along as they got.
 */
export async function performPoolWake(env: PoolWakeEnv, { pool, disks }: WakeTarget, { force }: WakeOptions): Promise<WakeResult> {
  if (disks.length === 0) throw new DiskError("failed", `Pool ${pool.name} is on no added disk.`);
  env.step("finding");
  const [{ devices }, { pools: imported }] = await Promise.all([env.helper.call("usb.list", {}), env.helper.call("pool.listImported", {})]);
  const found = disks.map((disk) => locate(disk, devices));
  const listed = imported.find((candidate) => candidate.guid === pool.guid);
  if (listed === undefined) {
    const unbound = found.filter((entry) => !entry.device.bound);
    if (unbound.length > 0) env.step("powering-on");
    for (const entry of unbound) await bind(env, entry.busId);
    env.step("waiting-for-pool");
    const importable = await waitForPool(env, pool.guid, force);
    await checkMembers(env, importable, disks);
    env.step("importing");
    await importPool(env, pool.guid, force);
  } else {
    await checkMembers(env, listed, disks);
  }
  env.step("mounting");
  return mountOwnDatasets(env, pool.guid, found);
}

function locate(disk: DiskRow, devices: readonly UsbDevice[]): FoundDisk {
  const found = findDisk(disk, devices);
  if (found.kind === "ambiguous") throw new DiskError("which-disk", "Several USB disks fit this disk. Pick the one that is it.");
  if (found.kind === "notFound") throw new DiskError("not-found", "The disk is not plugged in.");
  return { disk, busId: found.busId, device: found.device };
}

async function bind(env: PoolWakeEnv, busId: string): Promise<void> {
  try {
    await env.mutate(() => env.helper.call("usb.bind", { busId }));
  } catch (error) {
    if (error instanceof HelperError && error.code === "NotFound")
      throw new DiskError("not-found", "The disk is not plugged in.", { cause: error });
    throw error;
  }
}

interface PoolListing {
  readonly name: string;
  readonly layout: string;
  readonly members: readonly HostPoolMember[];
}

/**
 * What the host lists of the Pool, before it is imported or mounted (devices 0006): each Disk's member fills the stored
 * one's unknown facts, and a layout other than Single is never touched (part A: one Single Pool per Disk).
 */
async function checkMembers(env: PoolWakeEnv, listing: PoolListing, disks: readonly DiskRow[]): Promise<void> {
  // Bound since the first look: the devices list their block devices now.
  const { devices } = await env.helper.call("usb.list", {});
  for (const disk of disks) {
    const found = findDisk(disk, devices);
    const member = found.kind === "found" ? memberOnDevice(listing.members, found.device) : undefined;
    if (member !== undefined) env.fillMember(disk.id, member);
  }
  if (listing.layout !== "single") {
    throw new DiskError(
      "unsupported-layout",
      `Pool ${listing.name} is not on one disk alone. NotLost does not manage this layout, so it leaves the pool as it is.`,
    );
  }
}

/** Polls the importable pools, the one scan that may spin the disk up, until the GUID is listed. */
async function waitForPool(env: PoolWakeEnv, poolGuid: string, force: boolean): Promise<PoolListing> {
  const startedAt = env.clock().getTime();
  for (;;) {
    const { pools } = await env.helper.call("pool.listImportable", {});
    const pool = pools.find((candidate) => candidate.guid === poolGuid);
    if (pool !== undefined) {
      if (pool.heldElsewhere && !force) {
        throw new DiskError("pool-in-use-elsewhere", `Pool ${pool.name} was last used by another system and is not imported.`);
      }
      return pool;
    }
    const waited = env.clock().getTime() - startedAt;
    if (waited >= env.timings.wakeLimitMs) throw new DiskError("not-ready", "The disk is not ready.");
    await env.delay(Math.min(env.timings.wakePollMs, env.timings.wakeLimitMs - waited));
  }
}

async function importPool(env: PoolWakeEnv, guid: string, force: boolean): Promise<void> {
  try {
    await env.mutate(() => env.helper.call(force ? "pool.importForce" : "pool.import", { guid }));
  } catch (error) {
    throw toDiskError(error);
  }
}

async function mountOwnDatasets(env: PoolWakeEnv, poolGuid: string, found: readonly FoundDisk[]): Promise<WakeResult> {
  const { pools } = await env.helper.call("pool.listImported", {});
  const listing = pools.find((candidate) => candidate.guid === poolGuid);
  if (listing === undefined) throw new DiskError("failed", "The pool is not imported.");
  const { datasets: all } = await env.helper.call("dataset.list", { pool: listing.name });
  const datasets = all.filter((dataset) => dataset.name === listing.name || dataset.name.startsWith(`${listing.name}/`));
  const locked = datasets.some((dataset) => dataset.encrypted);
  const toMount = datasets
    .filter((dataset) => !dataset.mounted && dataset.canMount === "on" && !dataset.encrypted)
    .toSorted((a, b) => depth(a.name) - depth(b.name));
  for (const dataset of toMount) await env.mutate(() => env.helper.call("dataset.mount", { dataset: dataset.name }));
  const ports = found.map(({ disk, busId }) => ({ diskId: disk.id, busId }));
  return { poolName: listing.name, poolGuid, locked, ports, listing };
}

/** Parents before children: a child mounts inside its parent. */
export function depth(dataset: string): number {
  return dataset.split("/").length;
}
