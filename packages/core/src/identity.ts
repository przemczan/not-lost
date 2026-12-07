import { eq } from "drizzle-orm";
import type { Db } from "./database.ts";
import { disks, smbShares } from "./schema.ts";

/** One known disk, identity columns only. */
export interface KnownDisk {
  readonly id: string;
  readonly usbVendor: string;
  readonly usbProduct: string;
  readonly usbSerial: string;
  readonly poolName: string | null;
  readonly poolGuid: string | null;
}

/** The helper's read of the `disks` table: no job, run or settings data (platform 0003, 0010). */
export function listKnownDisks(db: Db): KnownDisk[] {
  return db
    .select({
      id: disks.id,
      usbVendor: disks.usbVendor,
      usbProduct: disks.usbProduct,
      usbSerial: disks.usbSerial,
      poolName: disks.poolName,
      poolGuid: disks.poolGuid,
    })
    .from(disks)
    .all();
}

/** What mounting a share needs. */
export interface SmbShareCredentials {
  readonly id: string;
  readonly address: string;
  readonly username: string;
  readonly encryptedPassword: string;
}

export function readSmbShare(db: Db, id: string): SmbShareCredentials | undefined {
  return db
    .select({
      id: smbShares.id,
      address: smbShares.address,
      username: smbShares.username,
      encryptedPassword: smbShares.encryptedPassword,
    })
    .from(smbShares)
    .where(eq(smbShares.id, id))
    .get();
}
