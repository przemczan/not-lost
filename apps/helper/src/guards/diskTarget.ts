import type { HostPoolSpace, PoolSpaceDiskBlock } from "@notlost/contracts";
import type { KnownTargets } from "@notlost/core";
import {
  usbFingerprint,
  type DiskLayout,
  type DiskPreparationPort,
  type FileSystemPort,
  type Partition,
  type UsbDisk,
  type UsbPort,
} from "@notlost/host";
import { isDiskInUse, type BlockUsage } from "../blockUsage.ts";
import { notAllowed, notFound } from "../failure.ts";
import { partitionSpace, poolSpaceBlock, readPoolSpaces, type PartitionSpace } from "./poolSpaces.ts";
import type { PreparingDisks } from "./preparingDisks.ts";

export interface DiskTargetGuardOptions {
  readonly usb: UsbPort;
  readonly fileSystem: FileSystemPort;
  readonly diskPreparation: DiskPreparationPort;
  readonly blockUsage: BlockUsage;
  readonly preparingDisks: PreparingDisks;
  /** Opens the database read-only, reads the known Disks and Pools and closes it again. */
  readonly readKnownTargets: () => KnownTargets;
  /** The pool holding `/` or one in `NOTLOST_PROTECTED_POOLS`. */
  readonly isSystemPool: (name: string) => Promise<boolean>;
}

/** A disk the helper may write to: the USB device and the kernel name of its one disk, such as `sdb`. */
export interface DiskTarget {
  readonly device: UsbDisk;
  readonly disk: string;
}

/** A stored Disk the guard "a stored Disk to add a pool to" passed, with the layout it read last (platform 0017). */
export interface StoredDiskTarget extends DiskTarget {
  readonly layout: DiskLayout;
}

/** Why a stored Disk offers no space, as the refusal says it. */
const BLOCK_PROBLEM: Record<PoolSpaceDiskBlock, string> = {
  "wrong-table": "has no GPT: a pool is only added to a Disk with one",
  "whole-disk-pool": "holds a pool on its Whole disk, which leaves no space",
};

export interface DiskBeingPreparedOptions {
  /** The pool the operation is about, by GUID: its own devices don't make the disk in use. */
  readonly poolGuid?: string;
}

/**
 * The checks of a disk a destructive operation names (platform 0016), run under the disk's lock just before the
 * host command. The disk is found from its bus id through `usb.listDisks()` only, so a disk that isn't behind USB
 * can't be named; then a system pool on it is refused first, before the `disks` table is read.
 */
export class DiskTargetGuard {
  private readonly options: DiskTargetGuardOptions;

  constructor(options: DiskTargetGuardOptions) {
    this.options = options;
  }

  /** Whether a `disks` row has this fingerprint. Disks the helper bound since it started don't count. */
  isStoredDisk(fingerprint: string): boolean {
    return this.options
      .readKnownTargets()
      .disks.some((disk) => usbFingerprint(disk.usbVendor, disk.usbProduct, disk.usbSerial) === fingerprint);
  }

  /**
   * A disk `disk.readLayout` may read: a listed USB disk in no system pool. A stored Disk is read whatever holds it, as
   * reading runs only `lsblk` and `wipefs --no-act` and its own Pool is imported while it is in use. Any other disk
   * must not be in use, the pools its preparation created aside: Pick a disk shows that refusal as why it can't be
   * picked.
   */
  async diskForRead(busId: string): Promise<DiskTarget> {
    const { preparingDisks } = this.options;
    const listed = await this.options.usb.listDisks();
    preparingDisks.dropUnlisted(listed);
    const target = diskOf(listed, busId);
    await this.refuseSystemPoolDisk(target);
    preparingDisks.dropStored((fingerprint) => this.isStoredDisk(fingerprint));
    if (this.isStoredDisk(target.device.fingerprint)) return target;
    await this.refuseInUse(target, this.createdGuids(target));
    return target;
  }

  /** A disk `disk.wipe` may take: a USB disk that isn't a stored Disk, in no system pool and not in use. */
  async diskForWipe(busId: string): Promise<DiskTarget> {
    const listed = await this.options.usb.listDisks();
    this.options.preparingDisks.dropUnlisted(listed);
    const target = diskOf(listed, busId);
    await this.refuseSystemPoolDisk(target);
    if (this.isStoredDisk(target.device.fingerprint)) {
      throw notAllowed(`USB device ${busId} is a stored Disk: remove it from NotLost before wiping it.`);
    }
    await this.refuseInUse(target, new Set());
    return target;
  }

  /**
   * A disk being prepared that may be written to: in no system pool, not in use (the pools its preparation created
   * aside), and with no signature on it the preparation didn't write itself.
   */
  async diskBeingPrepared(busId: string, options: DiskBeingPreparedOptions = {}): Promise<DiskTarget> {
    const { preparingDisks } = this.options;
    const listed = await this.options.usb.listDisks();
    preparingDisks.dropUnlisted(listed);
    const target = diskOf(listed, busId);
    await this.refuseSystemPoolDisk(target);
    preparingDisks.dropStored((fingerprint) => this.isStoredDisk(fingerprint));
    if (!preparingDisks.has(target.device)) throw notAllowed(`USB device ${busId} is not a disk being prepared.`);
    const ignored = this.createdGuids(target);
    if (options.poolGuid !== undefined) ignored.add(options.poolGuid);
    await this.refuseInUse(target, ignored);
    const foreign = preparingDisks.foreignSignatures(target.device, await this.options.diskPreparation.readLayout(target.disk));
    if (foreign.length > 0) {
      const found = foreign.map(({ device, type }) => `${type} on ${device}`).join(", ");
      throw notAllowed(`USB device ${busId} holds data written since it was wiped: ${found}.`, "target-in-use");
    }
    return target;
  }

  /**
   * A stored Disk `disk.readPoolSpaces` and `confirmation.issue` may read for Add a pool (platform 0017): a listed USB
   * disk (`NotFound`), in no system pool (`target-system`), that is a stored Disk (`not-stored`). Its pools may be
   * imported: it reads only.
   */
  async storedDiskForRead(busId: string): Promise<DiskTarget> {
    const listed = await this.options.usb.listDisks();
    this.options.preparingDisks.dropUnlisted(listed);
    const target = diskOf(listed, busId);
    await this.refuseSystemPoolDisk(target);
    if (!this.isStoredDisk(target.device.fingerprint)) {
      throw notAllowed(`USB device ${busId} is not a stored Disk: add it to NotLost first.`, "not-stored");
    }
    return target;
  }

  /**
   * A stored Disk to add a pool to (platform 0017), checked under its lock just before `sgdisk`, `zpool labelclear` or
   * `zpool create`: the checks of `storedDiskForRead`, then nothing on it in use, a device of any imported pool
   * included (`target-in-use`), as its own pools are exported by then; then a GPT (`wrong-table`) and no pool on its
   * Whole disk (`whole-disk-pool`). Answers the layout it read, so the operation doesn't read it again.
   */
  async storedDiskToAddPoolTo(busId: string): Promise<StoredDiskTarget> {
    const target = await this.storedDiskForRead(busId);
    await this.refuseInUse(target, new Set());
    const layout = await this.options.diskPreparation.readLayout(target.disk);
    const blocked = await poolSpaceBlock(this.options, target.disk, layout);
    if (blocked !== null) throw notAllowed(`USB device ${busId} ${BLOCK_PROBLEM[blocked]}.`, blocked);
    return { ...target, layout };
  }

  /** Why the stored Disk offers no space, and every free space and Partition with what it holds, by start (platform 0017). */
  poolSpaces({ disk }: DiskTarget, layout: DiskLayout): Promise<{ blocked: PoolSpaceDiskBlock | null; spaces: HostPoolSpace[] }> {
    return readPoolSpaces(this.options, disk, layout);
  }

  /** What one Partition of the stored Disk holds for Add a pool (platform 0017). */
  partitionSpace({ disk }: DiskTarget, layout: DiskLayout, partition: Partition): Promise<PartitionSpace> {
    return partitionSpace(this.options, disk, layout, partition);
  }

  /** `target-system` when the disk holds a device of a system pool, imported or exported. */
  private async refuseSystemPoolDisk({ device, disk }: DiskTarget): Promise<void> {
    const { fileSystem, isSystemPool } = this.options;
    const [imported, importable] = await Promise.all([fileSystem.listImportedPools(), fileSystem.listImportablePools()]);
    for (const pool of [...imported, ...importable]) {
      if (pool.devices.includes(disk) && (await isSystemPool(pool.name))) {
        throw notAllowed(`USB device ${device.busId} holds system pool ${pool.name}.`, "target-system");
      }
    }
  }

  /** The GUIDs of the pools the disk's preparation created, which don't make it in use for the preparation. */
  private createdGuids({ device }: DiskTarget): Set<string> {
    return new Set(this.options.preparingDisks.createdPools(device).map((pool) => pool.guid));
  }

  /**
   * `target-in-use` when the disk or a partition of it is mounted, in swap, held, or a device of an imported pool
   * other than the `ignored` ones.
   */
  private async refuseInUse({ device, disk }: DiskTarget, ignored: ReadonlySet<string>): Promise<void> {
    const use = await this.options.blockUsage.diskUse(disk);
    if (isDiskInUse(use)) {
      const uses = [
        ...use.mounted.map((name) => `${name} is mounted`),
        ...use.inSwap.map((name) => `${name} is in swap`),
        ...use.held.map((name) => `${name} has holders`),
      ];
      throw notAllowed(`USB device ${device.busId} is in use: ${uses.join(", ")}.`, "target-in-use");
    }
    const pool = (await this.options.fileSystem.listImportedPools()).find(
      (candidate) => !ignored.has(candidate.guid) && candidate.devices.includes(disk),
    );
    if (pool !== undefined) throw notAllowed(`USB device ${device.busId} holds imported pool ${pool.name}.`, "target-in-use");
  }
}

/** The one disk behind a listed USB device. */
function diskOf(listed: readonly UsbDisk[], busId: string): DiskTarget {
  const device = listed.find((candidate) => candidate.busId === busId);
  if (device === undefined) throw notFound(`USB device ${busId} is not present.`);
  const [disk, ...others] = device.blockDevices;
  if (disk === undefined) throw notFound(`USB device ${busId} has no disk.`);
  if (others.length > 0) throw notAllowed(`USB device ${busId} has more than one disk, so which one is meant isn't clear.`);
  return { device, disk };
}
