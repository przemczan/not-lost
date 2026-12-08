import { getDisk, listPoolMembers, type Db, type PoolMemberRow } from "@notlost/core";

/** The problems of a Mirror Pool (devices 0007), in the words the user reads. */

export function incompleteMessage(poolName: string): string {
  return `Pool ${poolName} is mirrored, but its other disk isn't added yet. Add it to use this pool.`;
}

export function degradedMessage(present: string, missing: string): string {
  return `Mirrored on ${present} and ${missing}, but ${missing} is missing. Your data has only one copy until it is back.`;
}

export function staleMessage(stale: string, current: string): string {
  return `${stale} missed the changes made while it was away. Connect ${current} to wake this pool.`;
}

export function unknownMemberMessage(poolName: string): string {
  return `Pool ${poolName} was changed outside NotLost: it has a disk NotLost doesn't know. NotLost won't import it.`;
}

/** The label of a member's Disk, or a plain name for one on no added Disk. */
export function memberLabel(db: Db, member: Pick<PoolMemberRow, "diskId">): string {
  const disk = member.diskId === null ? undefined : getDisk(db, member.diskId);
  return disk?.label ?? "its other disk";
}

/** `pool-degraded`'s message for the Pool, naming the Disk of each member `missing` lists by vdev GUID. */
export function degradedMessageOf(db: Db, poolId: string, missing: ReadonlySet<string>): string {
  const members = listPoolMembers(db, poolId);
  const [absent] = members.filter((member) => member.vdevGuid !== null && missing.has(member.vdevGuid));
  const [present] = members.filter((member) => member !== absent);
  return degradedMessage(
    present === undefined ? "one disk" : memberLabel(db, present),
    absent === undefined ? "the other" : memberLabel(db, absent),
  );
}
