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

/** Why Open read-only is refused (devices 0012). */
export const NOT_STALE_ALONE_MESSAGE =
  "Open read-only only applies to a mirrored pool whose only disk here is the one that missed changes.";

export function unknownMemberMessage(poolName: string): string {
  return `Pool ${poolName} was changed outside NotLost: it has a disk NotLost doesn't know. NotLost won't import it.`;
}

/** The label of a member's Disk, or a plain name for one on no added Disk. */
export function memberLabel(db: Db, member: Pick<PoolMemberRow, "diskId">): string {
  const disk = member.diskId === null ? undefined : getDisk(db, member.diskId);
  return disk?.label ?? "its other disk";
}

/**
 * The Mirror's stale side, when it is the only side whose Disk is found (devices 0012): its member has `missing_since`,
 * and every other member is on a Disk not found, or on none.
 */
export function staleSideAlone(members: readonly PoolMemberRow[], isFound: (diskId: string) => boolean): PoolMemberRow | undefined {
  const present = members.filter((member) => member.diskId !== null && isFound(member.diskId));
  const [stale] = present;
  return present.length === 1 && stale?.missingSince !== null ? stale : undefined;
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
