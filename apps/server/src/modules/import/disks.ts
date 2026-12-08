import type { DiskAddition, DiskSummary, UsbDiskListing } from "@notlost/contracts";
import type { HelperClient } from "../../helper/index.ts";
import type { DiskDevices } from "../disks/index.ts";
import type { NasSyncDevice } from "./input.ts";

export interface ImportedDisk {
  readonly ok: true;
  /** Added now, or already a disk of NotLost's. */
  readonly added: boolean;
  readonly diskId: string;
  readonly label: string;
  /** The Disk's Pool nas-sync used, which the imported jobs sync to (devices 0006, sync 0008). */
  readonly poolId: string;
  readonly poolName: string;
  /** Where the pool's root dataset is mounted when imported: nas-sync's destinations are under it. */
  readonly poolRoot: string;
}

export type DiskImport = ImportedDisk | { readonly ok: false; readonly reason: string };

export interface DiskImportDeps {
  readonly disks: DiskDevices;
  readonly helper: HelperClient;
}

const notImported = (reason: string): DiskImport => ({ ok: false, reason });

const fingerprintOf = (listing: UsbDiskListing): string => `${listing.vendor}:${listing.product}:${listing.serial}`;

/** By its identity when nas-sync saved one, as the bus id may have changed since; else by the bus id. */
function findListing(device: NasSyncDevice, listings: readonly UsbDiskListing[]): UsbDiskListing | undefined {
  if (device.identity !== undefined && device.identity !== "") {
    return listings.find((listing) => fingerprintOf(listing) === device.identity);
  }
  return listings.find((listing) => listing.busId === device.id);
}

function untilSettled(disks: DiskDevices, additionId: string): Promise<DiskAddition> {
  return new Promise((resolve) => {
    const settle = (addition: DiskAddition | null): boolean => {
      if (addition === null || addition.additionId !== additionId) return false;
      if (addition.status !== "added" && addition.status !== "refused") return false;
      unsubscribe();
      resolve(addition);
      return true;
    };
    const unsubscribe = disks.onAdditionChange(settle);
    settle(disks.getAddition(additionId));
  });
}

/**
 * Finds the nas-sync device among the attached USB disks and makes it a NotLost Disk with every Pool on it through Add
 * disk, with no confirm, which wakes a sleeping disk once and puts it back to sleep. A disk that is already added is used as it is, so a
 * second import adds nothing.
 */
export async function importDisk(deps: DiskImportDeps, device: NasSyncDevice): Promise<DiskImport> {
  const { disks } = deps;
  let listings: UsbDiskListing[];
  try {
    listings = await disks.listUsbDisks();
  } catch (error) {
    return notImported(messageOf(error));
  }
  const listing = findListing(device, listings);
  if (listing === undefined) return notImported("It isn't attached.");
  if (listing.addedAs !== null) return knownDisk(deps, device, (disk) => disk.label === listing.addedAs);

  let additionId: string;
  try {
    additionId = await disks.startAddition({ busId: listing.busId, label: device.label, expectedPoolName: device.pool, confirm: true });
  } catch (error) {
    return notImported(messageOf(error));
  }
  const addition = await untilSettled(disks, additionId);
  if (addition.status === "added" && addition.diskId !== null) {
    const added = disks.get(addition.diskId);
    const pool = added === null ? undefined : poolNamed(added, device.pool);
    if (pool === undefined) return notImported(`It was added as ${addition.label}, but its pool ${device.pool} isn't listed.`);
    return withPoolRoot(deps, {
      ok: true,
      added: true,
      diskId: addition.diskId,
      label: addition.label,
      poolId: pool.id,
      poolName: device.pool,
      poolRoot: "",
    });
  }
  // Refused because the disk or its pool's GUID is known, past the pool-mismatch check: that disk has this pool.
  const known = addition.refusal?.code === "already-added" || addition.refusal?.code === "pool-already-added";
  if (known) return knownDisk(deps, device, (disk) => poolNamed(disk, device.pool) !== undefined);
  return notImported(addition.refusal?.message ?? "Add disk failed.");
}

async function knownDisk(deps: DiskImportDeps, device: NasSyncDevice, matches: (disk: DiskSummary) => boolean): Promise<DiskImport> {
  const candidates = deps.disks.list().filter(matches);
  const [disk] = candidates;
  if (disk === undefined || candidates.length > 1) return notImported("It is already added, but it isn't clear as which disk.");
  const pool = poolNamed(disk, device.pool);
  if (pool === undefined) {
    return notImported(`It is already added as ${disk.label}, whose pool is ${disk.poolName ?? "unknown"}, not ${device.pool}.`);
  }
  return withPoolRoot(deps, {
    ok: true,
    added: false,
    diskId: disk.id,
    label: disk.label,
    poolId: pool.id,
    poolName: device.pool,
    poolRoot: "",
  });
}

/** The Disk's Pool of that name, the one nas-sync used. */
function poolNamed(disk: DiskSummary, name: string): DiskSummary["pools"][number] | undefined {
  return disk.pools.find((pool) => pool.name === name);
}

/** The root dataset's mount point when the pool is imported now; `/<pool>`, ZFS's default, when not. */
async function withPoolRoot(deps: DiskImportDeps, disk: ImportedDisk): Promise<DiskImport> {
  const { helper } = deps;
  try {
    const { pools } = await helper.call("pool.listImported", {});
    if (!pools.some((pool) => pool.name === disk.poolName)) return { ...disk, poolRoot: `/${disk.poolName}` };
    const { datasets } = await helper.call("dataset.list", { pool: disk.poolName });
    const mountpoint = datasets.find((dataset) => dataset.name === disk.poolName)?.mountpoint;
    if (mountpoint === null || mountpoint === undefined || !mountpoint.startsWith("/")) {
      return notImported(`Its pool's root dataset has no mount point, so its sync tasks' folders can't be placed.`);
    }
    return { ...disk, poolRoot: mountpoint };
  } catch (error) {
    return notImported(messageOf(error));
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
