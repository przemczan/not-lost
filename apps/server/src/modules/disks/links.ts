import { getDisk, getPool, listPoolMembers, listPoolsOnDisk, type Db, type DiskRow, type PoolRow } from "@notlost/core";
import { DiskError } from "./types.ts";

/** How Disks and Pools link through the pool members (devices 0006), read from the database. */

export function requireDisk(db: Db, diskId: string): DiskRow {
  const disk = getDisk(db, diskId);
  if (disk === undefined) throw new DiskError("unknown-disk", "There is no such disk.");
  return disk;
}

export function requirePool(db: Db, poolId: string): PoolRow {
  const pool = getPool(db, poolId);
  if (pool === undefined) throw new DiskError("unknown-pool", "There is no such pool.");
  return pool;
}

/** The added Disks the Pool sits on, by id. */
export function disksOfPool(db: Db, poolId: string): DiskRow[] {
  return listPoolMembers(db, poolId).flatMap((member) => {
    const disk = member.diskId === null ? undefined : getDisk(db, member.diskId);
    return disk === undefined ? [] : [disk];
  });
}

/** The Pools with a member on the Disk, by name; the first is "the Disk's Pool" the Disk's summary shows. */
export function poolsOfDisk(db: Db, diskId: string): PoolRow[] {
  return listPoolsOnDisk(db, diskId);
}
