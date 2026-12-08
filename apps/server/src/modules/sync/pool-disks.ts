import type { Db } from "@notlost/core";
import { listPoolMembers } from "@notlost/core";

/** The ids of a Pool's added Disks, by id: the Disk pages its jobs and runs show on (sync 0008). */
export type PoolDiskIds = (poolId: string) => string[];

/** `PoolDiskIds` from the pool members in the database. */
export function poolDiskIdsIn(db: Db): PoolDiskIds {
  return (poolId) => listPoolMembers(db, poolId).flatMap((member) => (member.diskId === null ? [] : [member.diskId]));
}
