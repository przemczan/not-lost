import type { DiskLayout, DiskLayoutPartition, HostDiskLayout } from "@notlost/contracts";
import { listPoolMembers, type DiskRow } from "@notlost/core";
import type { DevicesCore } from "./devices-core.ts";
import { poolsOfDisk } from "./links.ts";
import { isWholeDiskMember, partitionOfMember } from "./member-partition.ts";
import { findDisk } from "./recognition.ts";

/**
 * The Disk's partitions and the Pool on each, read from the host only while the Disk is awake: `disk.readLayout` runs
 * wipefs, which would spin a sleeping disk up. A failed helper call is `unreadable`, handed to `onUnreadable`.
 */
export async function readDiskLayout(core: DevicesCore, disk: DiskRow, onUnreadable: (error: unknown) => void): Promise<DiskLayout> {
  const { power } = core.disk(disk).state;
  if (power === "not-found") return { read: false, reason: "not-found" };
  if (power !== "awake") return { read: false, reason: "asleep" };
  let layout: HostDiskLayout;
  try {
    const { devices } = await core.env.helper.call("usb.list", {});
    const found = findDisk(disk, devices);
    if (found.kind !== "found") return { read: false, reason: "not-found" };
    ({ layout } = await core.env.helper.call("disk.readLayout", { busId: found.busId }));
  } catch (error) {
    onUnreadable(error);
    return { read: false, reason: "unreadable" };
  }
  return { read: true, sizeBytes: layout.sizeBytes, ...poolsOnLayout(core, disk, layout) };
}

/** Each Partition with the Pool whose stored member on this Disk sits on it, by number, and the Pool on the Whole disk. */
function poolsOnLayout(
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
