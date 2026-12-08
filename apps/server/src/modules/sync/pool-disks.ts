import type { Db } from "@notlost/core";
import { listPoolMembers } from "@notlost/core";

/**
 * The ids of a Pool's added Disks, by id: the Disk pages its jobs and runs show on (sync 0008). None for a run whose
 * Pool is destroyed (devices 0011).
 */
export type PoolDiskIds = (poolId: string | null) => string[];

/** `PoolDiskIds` from the pool members in the database. */
export function poolDiskIdsIn(db: Db): PoolDiskIds {
  return (poolId) =>
    poolId === null ? [] : listPoolMembers(db, poolId).flatMap((member) => (member.diskId === null ? [] : [member.diskId]));
}
