import type { HostPoolMember } from "@notlost/contracts";
import type { DiskRow, NewPoolMember, PoolMemberRow, PoolRow } from "@notlost/core";
import { HelperError } from "../../helper/index.ts";
import { toDiskError } from "./errors.ts";
import { incompleteMessage, NOT_STALE_ALONE_MESSAGE, staleMessage, staleSideAlone, unknownMemberMessage } from "./mirror-problems.ts";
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
  /** The Pool's members, as stored now. */
  readonly storedMembers: () => readonly PoolMemberRow[];
  /** Every added Disk: a migrated Pool's other side may be on any of them. */
  readonly addedDisks: () => readonly DiskRow[];
  /** A migrated Single Pool is a Mirror (devices 0006): stores it as one, with its other side. */
  readonly recordMirror: (otherSide: NewPoolMember) => void;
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
  /** The vdev GUIDs of the Mirror's members it was imported without (devices 0007). */
  readonly missing: readonly string[];
}

/**
 * How the Pool is imported: `force`, the user confirmed the pool is not in use elsewhere (devices 0003); `read-only`, a
 * Mirror's stale side alone, opened by hand so its files can be read (devices 0012).
 */
export type WakeMode = "normal" | "force" | "read-only";

export interface WakeOptions {
  readonly mode: WakeMode;
}

interface FoundDisk {
  readonly disk: DiskRow;
  readonly busId: string;
  readonly device: UsbDevice;
}

/**
 * Wakes a Pool (devices 0002, 0007): find each of its Disks, bind each one that isn't bound, wait until the Pool's GUID
 * is listed (a Mirror's with both members, up to the wake limit), fill its members' unknown facts, check its layout and
 * members, import it, degraded when a Mirror's member is missing, and mount its own datasets. Only this Pool is
 * imported. Read-only, it binds only the stale side's Disk, never waits for the other, and imports nothing else
 * (devices 0012). It saves nothing itself; a failure is a `DiskError` and the Disks stay as far along as they got.
 */
export async function performPoolWake(env: PoolWakeEnv, { pool, disks }: WakeTarget, { mode }: WakeOptions): Promise<WakeResult> {
  if (disks.length === 0) throw new DiskError("failed", `Pool ${pool.name} is on no added disk.`);
  env.step("finding");
  const [{ devices }, { pools: imported }] = await Promise.all([env.helper.call("usb.list", {}), env.helper.call("pool.listImported", {})]);
  const listed = imported.find((candidate) => candidate.guid === pool.guid);
  const readOnly = mode === "read-only";
  if (readOnly && listed !== undefined) throw new DiskError("not-applicable", `Pool ${pool.name} is imported already.`);
  // Devices 0007: a Mirror with a side on no added Disk is never woken, so nothing is bound for it. One imported
  // already, as while Add a mirror disk waits for Add disk, goes on being used (devices spec).
  if (listed === undefined && env.storedMembers().some(isWaiting)) throw new DiskError("pool-incomplete", incompleteMessage(pool.name));
  const found = locateAll(pool, disks, devices);
  if (readOnly) requireStaleSideAlone(pool, env.storedMembers(), new Set(found.map((entry) => entry.disk.id)));
  let missing: readonly string[];
  if (listed === undefined) {
    const unbound = found.filter((entry) => !entry.device.bound);
    if (unbound.length > 0) env.step("powering-on");
    for (const entry of unbound) await bind(env, entry.busId);
    env.step("waiting-for-pool");
    // A Mirror waits for the member of each Disk found; one whose Disk isn't plugged in isn't waited for.
    const importable = await waitForPool(env, pool.guid, mode === "force", pool.layout === "mirror" ? found.length : 0);
    missing = await checkListing(env, pool, importable, { imported: false, readOnly });
    env.step("importing");
    await importPool(env, pool.guid, mode);
  } else {
    missing = await checkListing(env, pool, listed, { imported: true, readOnly: false });
  }
  env.step("mounting");
  return { ...(await mountOwnDatasets(env, pool.guid, found)), missing };
}

/** Finds each Disk, one by one. A Mirror's Disk that isn't plugged in is left out, as long as one of them is found. */
function locateAll(pool: PoolRow, disks: readonly DiskRow[], devices: readonly UsbDevice[]): FoundDisk[] {
  const found: FoundDisk[] = [];
  for (const disk of disks) {
    const result = findDisk(disk, devices);
    if (result.kind === "ambiguous") throw new DiskError("which-disk", "Several USB disks fit this disk. Pick the one that is it.");
    if (result.kind === "found") found.push({ disk, busId: result.busId, device: result.device });
    else if (pool.layout !== "mirror") throw new DiskError("not-found", "The disk is not plugged in.");
  }
  if (found.length === 0) throw new DiskError("not-found", "The disk is not plugged in.");
  return found;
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
  readonly absentMembers: readonly string[];
}

/**
 * What the host lists of the Pool, before it is imported or mounted (devices 0006, 0007): each Disk's member fills the
 * stored one's unknown facts; a migrated Single Pool that is a Mirror is stored as one; a layout NotLost doesn't manage,
 * a member it doesn't know or a stale Mirror Disk alone stops the wake. Returns the vdev GUIDs of the Mirror's members
 * that are missing, so the Pool imports degraded; none read-only, where the stale side must be the only one listed.
 */
async function checkListing(
  env: PoolWakeEnv,
  pool: PoolRow,
  listing: PoolListing,
  { imported, readOnly }: { readonly imported: boolean; readonly readOnly: boolean },
): Promise<readonly string[]> {
  // Bound since the first look: the devices list their block devices now.
  const { devices } = await env.helper.call("usb.list", {});
  const disks = env.addedDisks();
  const ownDiskIds = new Set(env.storedMembers().flatMap((member) => (member.diskId === null ? [] : [member.diskId])));
  for (const disk of disks.filter((candidate) => ownDiskIds.has(candidate.id))) {
    const found = findDisk(disk, devices);
    const member = found.kind === "found" ? memberOnDevice(listing.members, found.device) : undefined;
    if (member !== undefined) env.fillMember(disk.id, member);
  }
  if (listing.layout !== "single" && listing.layout !== "mirror") {
    throw new DiskError(
      "unsupported-layout",
      `Pool ${listing.name} is not on one disk alone or mirrored on two. NotLost does not manage this layout, so it leaves the pool as it is.`,
    );
  }
  let layout = pool.layout;
  if (layout === "single" && listing.layout === "mirror") {
    storeAsMirror(env, listing, devices, disks);
    layout = "mirror";
  }
  const stored = env.storedMembers();
  if (!imported && stored.some(isWaiting)) throw new DiskError("pool-incomplete", incompleteMessage(listing.name));
  // A stored Mirror listed as anything else was changed outside NotLost.
  if (layout !== listing.layout) throw new DiskError("unknown-member", unknownMemberMessage(listing.name));
  checkMembers(listing, stored, disks, devices);
  if (readOnly) {
    requireStaleListedAlone(listing, stored);
    return [];
  }
  return layout === "mirror" ? missingMembers(listing, stored, disks) : [];
}

/** Read-only (devices 0012): the Disk of a stored Mirror's stale side is the only one of its Disks found. */
function requireStaleSideAlone(pool: PoolRow, stored: readonly PoolMemberRow[], found: ReadonlySet<string>): void {
  const alone = pool.layout === "mirror" && staleSideAlone(stored, (diskId) => found.has(diskId)) !== undefined;
  if (!alone) throw new DiskError("not-applicable", NOT_STALE_ALONE_MESSAGE);
}

/** Read-only (devices 0012): the host lists the stale side's member alone, as present. */
function requireStaleListedAlone(listing: PoolListing, stored: readonly PoolMemberRow[]): void {
  const listed = new Set(listing.members.map((member) => member.vdevGuid));
  const present = stored.filter((member) => member.vdevGuid !== null && listed.has(member.vdevGuid));
  const [stale] = present;
  if (present.length !== 1 || stale?.missingSince === null) throw new DiskError("not-applicable", NOT_STALE_ALONE_MESSAGE);
}

/**
 * A Pool migrated as Single that the labels show is a Mirror (devices 0006): stored as one, its other side on the added
 * Disk it sits on, or on no Disk when it is on none.
 */
function storeAsMirror(env: PoolWakeEnv, listing: PoolListing, devices: readonly UsbDevice[], disks: readonly DiskRow[]): void {
  const ownGuids = new Set(env.storedMembers().map((member) => member.vdevGuid));
  const other = listing.members.find((member) => !ownGuids.has(member.vdevGuid));
  const otherGuid = other?.vdevGuid ?? listing.absentMembers.find((guid) => !ownGuids.has(guid));
  if (otherGuid === undefined) throw new DiskError("unknown-member", unknownMemberMessage(listing.name));
  const otherDisk =
    other === undefined
      ? undefined
      : disks.find((disk) => {
          const found = findDisk(disk, devices);
          return found.kind === "found" && found.device.blockDevices.includes(other.disk);
        });
  env.recordMirror({
    diskId: otherDisk?.id ?? null,
    vdevGuid: otherGuid,
    partitionUuid: other?.partitionUuid ?? null,
    partitionNumber: other?.partitionNumber ?? null,
    wholeDisk: other?.wholeDisk ?? null,
  });
}

/**
 * A member on no added Disk that isn't known to be lost (devices 0007): its Disk is still to be added. A lost one, with
 * `missing_since`, is a missing side, and the Pool wakes degraded without it.
 */
function isWaiting(member: PoolMemberRow): boolean {
  return member.diskId === null && member.missingSince === null;
}

/**
 * Every vdev GUID listed, present or absent, must be a stored member's, and each present member's device must be on
 * its own Disk, on the stored Partition (devices 0006): else the Pool was changed outside NotLost. A member waiting on
 * no Disk is listed only while the Pool is imported, between Attach or Replace and Add disk (devices spec); while ZFS
 * replaces a side the Mirror has three members.
 */
function checkMembers(
  listing: PoolListing,
  stored: readonly PoolMemberRow[],
  disks: readonly DiskRow[],
  devices: readonly UsbDevice[],
): void {
  const unknown = (): DiskError => new DiskError("unknown-member", unknownMemberMessage(listing.name));
  const byGuid = new Map(stored.flatMap((member) => (member.vdevGuid === null ? [] : [[member.vdevGuid, member] as const])));
  for (const guid of [...listing.members.map((member) => member.vdevGuid), ...listing.absentMembers]) {
    if (!byGuid.has(guid)) throw unknown();
  }
  for (const member of listing.members) {
    const own = byGuid.get(member.vdevGuid);
    if (own !== undefined && isWaiting(own)) continue;
    const disk = disks.find((candidate) => candidate.id === own?.diskId);
    const found = disk === undefined ? undefined : findDisk(disk, devices);
    const onItsDisk = found?.kind === "found" && found.device.blockDevices.includes(member.disk);
    const onItsPartition = own?.partitionUuid === null || own?.partitionUuid === member.partitionUuid;
    if (!onItsDisk || !onItsPartition) throw unknown();
  }
}

/**
 * The Mirror's members not listed, to import without (devices 0007). Refuses `stale-mirror-disk` when the only member
 * present is the one that missed changes.
 */
function missingMembers(listing: PoolListing, stored: readonly PoolMemberRow[], disks: readonly DiskRow[]): readonly string[] {
  const listed = new Set(listing.members.map((member) => member.vdevGuid));
  const present = stored.filter((member) => member.vdevGuid !== null && listed.has(member.vdevGuid));
  const absent = stored.filter((member) => member.vdevGuid === null || !listed.has(member.vdevGuid));
  const [stale] = present;
  const [current] = absent;
  if (stale !== undefined && current !== undefined && present.every((member) => member.missingSince !== null)) {
    throw new DiskError("stale-mirror-disk", staleMessage(labelOf(stale, disks), labelOf(current, disks)));
  }
  return absent.flatMap((member) => (member.vdevGuid === null ? [] : [member.vdevGuid]));
}

function labelOf(member: PoolMemberRow, disks: readonly DiskRow[]): string {
  return disks.find((disk) => disk.id === member.diskId)?.label ?? "its other disk";
}

/**
 * Polls the importable pools, the one scan that may spin the disk up, until the GUID is listed with at least
 * `expectedMembers` members present; at the wake limit, a Pool listed with fewer goes on as it is (devices 0007).
 */
async function waitForPool(env: PoolWakeEnv, poolGuid: string, force: boolean, expectedMembers: number): Promise<PoolListing> {
  const startedAt = env.clock().getTime();
  for (;;) {
    const { pools } = await env.helper.call("pool.listImportable", {});
    const pool = pools.find((candidate) => candidate.guid === poolGuid);
    const waited = env.clock().getTime() - startedAt;
    if (pool !== undefined) {
      if (pool.heldElsewhere && !force) {
        throw new DiskError("pool-in-use-elsewhere", `Pool ${pool.name} was last used by another system and is not imported.`);
      }
      if (pool.members.length >= expectedMembers || waited >= env.timings.wakeLimitMs) return pool;
    } else if (waited >= env.timings.wakeLimitMs) {
      throw new DiskError("not-ready", "The disk is not ready.");
    }
    await env.delay(Math.min(env.timings.wakePollMs, env.timings.wakeLimitMs - waited));
  }
}

const importOperations = { normal: "pool.import", force: "pool.importForce", "read-only": "pool.importReadOnly" } as const;

async function importPool(env: PoolWakeEnv, guid: string, mode: WakeMode): Promise<void> {
  try {
    await env.mutate(() => env.helper.call(importOperations[mode], { guid }));
  } catch (error) {
    throw toDiskError(error);
  }
}

async function mountOwnDatasets(env: PoolWakeEnv, poolGuid: string, found: readonly FoundDisk[]): Promise<Omit<WakeResult, "missing">> {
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
