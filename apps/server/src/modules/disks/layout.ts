import type { DiskLayout, DiskLayoutPartition, HelperResult, HostDiskLayout, PoolSpaceBlock } from "@notlost/contracts";
import { listPoolMembers, type DiskRow } from "@notlost/core";
import { HelperError } from "../../helper/index.ts";
import type { DevicesCore } from "./devices-core.ts";
import { poolsOfDisk } from "./links.ts";
import { isWholeDiskMember, partitionOfMember } from "./member-partition.ts";
import { findDisk } from "./recognition.ts";

/**
 * The Disk's partitions and the Pool on each, read from the host only while the Disk is awake: the read runs wipefs,
 * which would spin a sleeping disk up. It is `disk.readPoolSpaces`, which reads a stored Disk whose Pools are imported,
 * so it also says why Add a pool offers nothing here (platform 0017). A failed helper call is `unreadable` with the
 * helper's message, handed to `onUnreadable`.
 */
export async function readDiskLayout(core: DevicesCore, disk: DiskRow, onUnreadable: (error: unknown) => void): Promise<DiskLayout> {
  const { power } = core.disk(disk).state;
  if (power === "not-found") return { read: false, reason: "not-found", message: null };
  if (power !== "awake") return { read: false, reason: "asleep", message: null };
  let read: HelperResult<"disk.readPoolSpaces">;
  try {
    const { devices } = await core.env.helper.call("usb.list", {});
    const found = findDisk(disk, devices);
    if (found.kind !== "found") return { read: false, reason: "not-found", message: null };
    read = await core.env.helper.call("disk.readPoolSpaces", { busId: found.busId });
  } catch (error) {
    onUnreadable(error);
    return { read: false, reason: "unreadable", message: error instanceof HelperError ? error.message : null };
  }
  const { partitions, wholeDiskPoolId } = poolsOnLayout(core, disk, read.layout);
  return { read: true, sizeBytes: read.layout.sizeBytes, partitions, wholeDiskPoolId, addPool: spaceBlockOf(read) };
}

/** Why Add a pool offers nothing on the Disk, as `disk.readPoolSpaces` read it; null when it offers a space. */
export function spaceBlockOf(read: Pick<HelperResult<"disk.readPoolSpaces">, "blocked" | "spaces">): PoolSpaceBlock | null {
  if (read.blocked !== null) return read.blocked;
  return read.spaces.some((space) => space.kind !== "refused-partition") ? null : "no-space";
}

/** Each Partition with the Pool whose stored member on this Disk sits on it, by number, and the Pool on the Whole disk. */
export function poolsOnLayout(
  core: DevicesCore,
  disk: DiskRow,
  layout: HostDiskLayout,
): { partitions: DiskLayoutPartition[]; wholeDiskPoolId: string | null } {
  const poolOfPartition = new Map<number, string>();
  let wholeDiskPoolId: string | null = null;
  for (const pool of poolsOfDisk(core.db, disk.id)) {
    for (const member of listPoolMembers(core.db, pool.id)) {
      if (member.diskId !== disk.id) continue;
      if (isWholeDiskMember(member)) {
        wholeDiskPoolId ??= pool.id;
        continue;
      }
      const partition = partitionOfMember(member, layout.partitions);
      if (partition !== undefined && !poolOfPartition.has(partition.number)) poolOfPartition.set(partition.number, pool.id);
    }
  }
  const partitions = layout.partitions
    .map((partition) => ({
      number: partition.number,
      sizeBytes: partition.sizeBytes,
      poolId: poolOfPartition.get(partition.number) ?? null,
    }))
    .toSorted((a, b) => a.number - b.number);
  return { partitions, wholeDiskPoolId };
}
