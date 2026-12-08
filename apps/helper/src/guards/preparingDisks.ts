import type { DiskLayout, DiskSignature, UsbDisk } from "@notlost/host";

/** A pool `pool.create` made on a disk being prepared. */
export interface CreatedPool {
  readonly name: string;
  readonly guid: string;
}

interface PreparingDisk {
  readonly busId: string;
  /** What the preparation itself wrote since the wipe, as `signatureKey` gives it. */
  readonly written: Set<string>;
  /** The pools the preparation created on the disk, by GUID, until they are destroyed or the disk is added. */
  readonly created: Map<string, CreatedPool>;
}

const signatureKey = ({ device, type }: DiskSignature): string => `${device}:${type}`;

/**
 * The disks being prepared (platform 0016): USB disks wiped by the helper, which may then be written to without a
 * further typed confirmation. Kept in memory only, so a helper restart empties it.
 */
export class PreparingDisks {
  /** By fingerprint. */
  private readonly disks = new Map<string, PreparingDisk>();

  /** Called once a wipe of the disk succeeded: it has no signature left, and no pool the preparation created. */
  markPrepared(device: UsbDisk): void {
    this.disks.set(device.fingerprint, { busId: device.busId, written: new Set(), created: new Map() });
  }

  /** Records what a step of the preparation wrote, such as a partition table or a new pool's labels, from a layout read after it. */
  noteWritten(device: UsbDisk, layout: DiskLayout): void {
    const disk = this.preparing(device);
    if (disk === undefined) return;
    for (const signature of layout.signatures) disk.written.add(signatureKey(signature));
  }

  /** Records a pool `pool.create` made on the disk: it doesn't make the disk in use for the preparation's next steps. */
  noteCreated(device: UsbDisk, pool: CreatedPool): void {
    this.preparing(device)?.created.set(pool.guid, { name: pool.name, guid: pool.guid });
  }

  /** The pools the preparation created on the disk, oldest first; none when it isn't being prepared. */
  createdPools(device: UsbDisk): CreatedPool[] {
    return [...(this.preparing(device)?.created.values() ?? [])];
  }

  /** Whether a disk being prepared has this pool as one its preparation created. */
  isCreated(guid: string): boolean {
    return [...this.disks.values()].some((disk) => disk.created.has(guid));
  }

  /** Forgets a destroyed pool, whichever disk it was created on. */
  forgetPool(guid: string): void {
    for (const disk of this.disks.values()) disk.created.delete(guid);
  }

  /** Drops each disk `usb.list` no longer shows at its bus id. Run on every listing, so an unplugged disk never comes back. */
  dropUnlisted(listed: readonly UsbDisk[]): void {
    for (const [fingerprint, { busId }] of this.disks) {
      if (!listed.some((device) => device.fingerprint === fingerprint && device.busId === busId)) this.disks.delete(fingerprint);
    }
  }

  /** Drops each disk now stored as a Disk: its `disks` row knows it from now on. */
  dropStored(isStored: (fingerprint: string) => boolean): void {
    for (const fingerprint of this.disks.keys()) {
      if (isStored(fingerprint)) this.disks.delete(fingerprint);
    }
  }

  /** Whether this device, at this bus id, is being prepared. Call `dropUnlisted` and `dropStored` first. */
  has(device: UsbDisk): boolean {
    return this.preparing(device) !== undefined;
  }

  /** The signatures in `layout` the preparation didn't write: anything there is someone else's data. */
  foreignSignatures(device: UsbDisk, layout: DiskLayout): DiskSignature[] {
    const written = this.preparing(device)?.written ?? new Set<string>();
    return layout.signatures.filter((signature) => !written.has(signatureKey(signature)));
  }

  private preparing(device: UsbDisk): PreparingDisk | undefined {
    const disk = this.disks.get(device.fingerprint);
    return disk?.busId === device.busId ? disk : undefined;
  }
}
