import type { HostPartition } from "@notlost/contracts";
import type { PoolMemberRow } from "@notlost/core";

/** A stored member's facts that tell where on its Disk it sits. */
export type MemberPlace = Pick<PoolMemberRow, "wholeDisk" | "partitionUuid" | "partitionNumber">;

/** Whether the stored member is its Disk's Whole disk: marked so, or with neither its Partition's UUID nor its number known. */
export function isWholeDiskMember(member: MemberPlace): boolean {
  return member.wholeDisk === true || (member.partitionUuid === null && member.partitionNumber === null);
}

/**
 * The Partition of the Disk's layout the stored member sits on: by its UUID, whatever the case, or by its number when
 * its UUID isn't known; undefined for none, and for a Whole-disk member.
 */
export function partitionOfMember<Partition extends Pick<HostPartition, "number" | "uuid">>(
  member: MemberPlace,
  partitions: readonly Partition[],
): Partition | undefined {
  if (isWholeDiskMember(member)) return undefined;
  const { partitionUuid } = member;
  return partitions.find((candidate) =>
    partitionUuid !== null ? candidate.uuid.toLowerCase() === partitionUuid.toLowerCase() : candidate.number === member.partitionNumber,
  );
}
