import type { HostPoolSpace, PartitionRefusal, PoolSpaceDiskBlock } from "@notlost/contracts";
import type { KnownTargets } from "@notlost/core";
import { isDeviceRef, partitionDeviceName, type DiskLayout, type FileSystemPort, type Partition } from "@notlost/host";

/**
 * What each space of a stored Disk holds for Add a pool (platform 0017), so `disk.readPoolSpaces`, the guard "a stored
 * Disk to add a pool to", `confirmation.issue` and the operations read it by the same rules. Reads only: `zdb -l` of
 * each ZFS member, and the pools the host and the database know.
 */

export interface PoolSpaceReaders {
  readonly fileSystem: FileSystemPort;
  /** Opens the database read-only, reads the known Disks and Pools and closes it again. */
  readonly readKnownTargets: () => KnownTargets;
}

/** A Partition of the Disk as Add a pool sees it. */
export type PartitionSpace = Extract<HostPoolSpace, { kind: "empty-partition" | "destroyed-pool" | "refused-partition" }>;

const PARTUUID_PREFIX = "/dev/disk/by-partuuid/";
const ZFS_MEMBER = "zfs_member";

/** Every type `lsblk` and `wipefs` see on the Partition, the file system first. */
function typesOn(disk: string, layout: DiskLayout, partition: Partition): string[] {
  const device = partitionDeviceName(disk, partition.number);
  const signatures = layout.signatures.filter((signature) => signature.device === device).map((signature) => signature.type);
  return partition.fileSystem === null ? signatures : [partition.fileSystem, ...signatures];
}

/** The ZFS label on the Partition, read by its stable path; null when it has no unique id or no label naming a pool. */
async function labelOn(readers: PoolSpaceReaders, partition: Partition) {
  const ref = `${PARTUUID_PREFIX}${partition.uuid}`;
  return isDeviceRef(ref) && partition.uuid !== "" ? readers.fileSystem.readDeviceLabel(ref) : null;
}

/**
 * `wrong-table` for a disk without a GPT, `whole-disk-pool` when a ZFS label on one of its Partitions says its pool
 * took the whole disk; null when the disk may offer a space.
 */
export async function poolSpaceBlock(readers: PoolSpaceReaders, disk: string, layout: DiskLayout): Promise<PoolSpaceDiskBlock | null> {
  if (layout.tableType !== "gpt") return "wrong-table";
  for (const partition of layout.partitions) {
    if (!typesOn(disk, layout, partition).includes(ZFS_MEMBER)) continue;
    if ((await labelOn(readers, partition))?.wholeDisk === true) return "whole-disk-pool";
  }
  return null;
}

/** The pool GUIDs a destroyed pool's label mustn't have: imported, importable or stored. */
export type KnownPoolGuids = () => Promise<ReadonlySet<string>>;

/** Reads the known GUIDs once, the first time a destroyed pool's label asks for them. */
export function knownPoolGuids(readers: PoolSpaceReaders): KnownPoolGuids {
  let known: Promise<ReadonlySet<string>> | undefined;
  return () => {
    known ??= (async () => {
      const [imported, importable] = await Promise.all([readers.fileSystem.listImportedPools(), readers.fileSystem.listImportablePools()]);
      const stored = readers.readKnownTargets().pools;
      return new Set([...imported, ...importable, ...stored].map((pool) => pool.guid));
    })();
    return known;
  };
}

/**
 * What one Partition holds: nothing at all (`empty-partition`); only a ZFS label of a destroyed pool whose GUID
 * belongs to no imported, importable or stored pool (`destroyed-pool`); or a refusal with what was found. A ZFS label
 * beside any other signature, or one zdb can't read, is `unknown-signature`; an active or exported one `pool-label`;
 * a destroyed one whose GUID is known `known-pool`; any other file system `file-system`.
 */
export async function partitionSpace(
  readers: PoolSpaceReaders,
  disk: string,
  layout: DiskLayout,
  partition: Partition,
  known: KnownPoolGuids = knownPoolGuids(readers),
): Promise<PartitionSpace> {
  const { number, sizeBytes } = partition;
  const refused = (reason: Extract<PartitionSpace, { kind: "refused-partition" }>["reason"], found: string | null): PartitionSpace => ({
    kind: "refused-partition",
    number,
    sizeBytes,
    reason,
    found,
  });
  const types = typesOn(disk, layout, partition);
  if (types.length === 0) return { kind: "empty-partition", number, sizeBytes };
  const other = types.find((type) => type !== ZFS_MEMBER);
  if (types.includes(ZFS_MEMBER)) {
    if (other !== undefined) return refused("unknown-signature", other);
    const label = await labelOn(readers, partition);
    if (label === null) return refused("unknown-signature", ZFS_MEMBER);
    if (label.state !== "destroyed") return refused("pool-label", label.poolName);
    if ((await known()).has(label.poolGuid)) return refused("known-pool", label.poolName);
    return { kind: "destroyed-pool", number, sizeBytes, oldPool: { name: label.poolName, guid: label.poolGuid } };
  }
  return partition.fileSystem === null ? refused("unknown-signature", other ?? null) : refused("file-system", partition.fileSystem);
}

/** Every free space and Partition of the disk, by start, or none when the disk is blocked. */
export async function readPoolSpaces(
  readers: PoolSpaceReaders,
  disk: string,
  layout: DiskLayout,
): Promise<{ blocked: PoolSpaceDiskBlock | null; spaces: HostPoolSpace[] }> {
  const blocked = await poolSpaceBlock(readers, disk, layout);
  if (blocked !== null) return { blocked, spaces: [] };
  const known = knownPoolGuids(readers);
  const spaces: { startBytes: number; space: HostPoolSpace }[] = layout.freeSpaces.map(({ startBytes, sizeBytes }) => ({
    startBytes,
    space: { kind: "free-space", startBytes, sizeBytes },
  }));
  for (const partition of layout.partitions) {
    spaces.push({ startBytes: partition.startBytes, space: await partitionSpace(readers, disk, layout, partition, known) });
  }
  return { blocked, spaces: spaces.toSorted((a, b) => a.startBytes - b.startBytes).map(({ space }) => space) };
}

/** Why a Partition can't take what an operation asked of it, for the refusal's message. */
export function partitionSpaceProblem(space: PartitionSpace): string {
  if (space.kind === "empty-partition") return "is empty";
  if (space.kind === "destroyed-pool") return `holds the label of destroyed pool ${space.oldPool.name}, which must be cleared first`;
  return REFUSAL_PROBLEMS[space.reason](space.found);
}

const REFUSAL_PROBLEMS: Record<PartitionRefusal, (found: string | null) => string> = {
  "file-system": (found) => `holds a ${found ?? "file system"} file system`,
  "pool-label": (found) => `holds a label of pool ${found ?? "with no name"}, which may still be in use`,
  "known-pool": (found) =>
    `holds a label of destroyed pool ${found ?? "with no name"}, whose GUID a pool on this host or in NotLost still has`,
  "unknown-signature": (found) => `holds ${found ?? "a signature"}, which NotLost doesn't clear`,
};
