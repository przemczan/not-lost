import type { FileSystemPort, ImportedPool, UsbDisk, UsbPort } from "@notlost/host";
import { notAllowed, notFound } from "../failure.ts";
import { refuseReadOnlyPool, type TargetGuard } from "../targets.ts";
import type { PreparingDisks } from "./preparingDisks.ts";

export interface PoolTargetGuardOptions {
  readonly usb: UsbPort;
  readonly fileSystem: FileSystemPort;
  readonly guard: TargetGuard;
  readonly preparingDisks: PreparingDisks;
  /** Whether a `disks` row has this fingerprint; disks the helper bound since it started don't count. */
  readonly isStoredDisk: (fingerprint: string) => boolean;
}

/** A pool a destructive operation may take, with the USB device of each disk it is on, in the pool's order. */
export interface PoolTarget {
  readonly pool: ImportedPool;
  readonly devices: readonly UsbDisk[];
}

/**
 * The checks of a pool a destructive operation names (platform 0016), run under the pool's lock just before the host
 * command: not a system pool, imported and known by its GUID, and every device of it on a stored Disk's USB device or
 * on a disk being prepared, so a pool that gained a device on an internal disk is refused.
 */
export class PoolTargetGuard {
  private readonly options: PoolTargetGuardOptions;

  constructor(options: PoolTargetGuardOptions) {
    this.options = options;
  }

  /**
   * `target-system` for a system pool, first, and for a pool with a device that resolves to neither a stored Disk nor
   * a disk being prepared, or a missing device whose vdev GUID isn't a stored member's. `NotFound` when it isn't
   * imported; `NotAllowed` when its GUID isn't known, and `pool-read-only` when it is imported read-only.
   */
  async poolTarget(name: string): Promise<PoolTarget> {
    const { fileSystem, guard, usb, preparingDisks, isStoredDisk } = this.options;
    if (await guard.isSystemPool(name)) throw notAllowed(`${name} is a system pool.`, "target-system");
    const pool = (await fileSystem.listImportedPools()).find((candidate) => candidate.name === name);
    if (pool === undefined) throw notFound(`Pool ${name} is not imported.`);
    if (!guard.isKnownPoolGuid(pool.guid)) throw notAllowed(`Pool ${name} is not a known disk's.`);
    refuseReadOnlyPool(pool);

    const status = await fileSystem.poolStatus(name);
    const storedMembers = new Set(guard.storedPool(pool.guid)?.memberVdevGuids ?? []);
    const missing = status.members.find((member) => member.device === null && !storedMembers.has(member.vdevGuid));
    if (missing !== undefined) {
      throw notAllowed(`Pool ${name} misses device ${missing.vdevGuid}, which isn't a stored member of it.`, "target-system");
    }

    const listed = await usb.listDisks();
    preparingDisks.dropUnlisted(listed);
    preparingDisks.dropStored(isStoredDisk);
    const disks = [...new Set([...pool.devices, ...status.members.flatMap((member) => (member.device === null ? [] : [member.device]))])];
    const devices = disks.map((disk) => {
      const device = listed.find((candidate) => candidate.blockDevices.includes(disk));
      if (device === undefined || !(isStoredDisk(device.fingerprint) || preparingDisks.has(device))) {
        throw notAllowed(
          `Pool ${name} has a device on ${disk}, which is neither a stored Disk nor a disk being prepared.`,
          "target-system",
        );
      }
      return device;
    });
    return { pool, devices: [...new Map(devices.map((device) => [device.busId, device])).values()] };
  }
}
