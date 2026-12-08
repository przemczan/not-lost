import { addDisk, insertPool, type Db } from "@notlost/core";

const NOW = "2026-01-01T00:00:00.000Z";

export interface SeedPool {
  readonly id: string;
  readonly name: string;
}

/**
 * A Disk with a Single Pool per entry, each with its one member on the Disk, as Add disk saves them (devices 0006). By
 * default one Pool, `pool-<id>` named after the Disk. For the sync tests that need Disks and Pools in the database only.
 */
export function seedDisk(db: Db, disk: { readonly id: string; readonly label?: string; readonly pools?: readonly SeedPool[] }): void {
  const pools = disk.pools ?? [{ id: `pool-${disk.id}`, name: disk.id }];
  addDisk(
    db,
    {
      disk: {
        id: disk.id,
        label: disk.label ?? `Disk ${disk.id}`,
        usbVendor: "0781",
        usbProduct: "5583",
        usbSerial: disk.id,
        usbPort: "2-1",
        usbModel: null,
        sizeBytes: null,
      },
      pools: pools.map((pool) => ({
        pool: { ...pool, guid: `guid-${pool.id}`, layout: "single" as const },
        members: [{ diskId: disk.id, vdevGuid: null, partitionUuid: null, partitionNumber: null, wholeDisk: null }],
      })),
    },
    NOW,
  );
}

/** A Mirror Pool on two Disks already seeded. */
export function seedMirrorPool(db: Db, pool: SeedPool, diskIds: readonly [string, string]): void {
  insertPool(
    db,
    { ...pool, guid: `guid-${pool.id}`, layout: "mirror" },
    diskIds.map((diskId) => ({ diskId, vdevGuid: null, partitionUuid: null, partitionNumber: null, wholeDisk: null })),
    NOW,
  );
}
