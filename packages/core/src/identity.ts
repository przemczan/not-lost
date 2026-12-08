import { eq, isNotNull } from "drizzle-orm";
import type { Db } from "./database.ts";
import { disks, poolMembers, pools, smbShares } from "./schema.ts";

/** One known Disk, identity columns only. */
export interface KnownDisk {
  readonly id: string;
  readonly usbVendor: string;
  readonly usbProduct: string;
  readonly usbSerial: string;
}

/** One known Pool: its GUID and the vdev GUIDs of its members that are known yet (devices 0006). */
export interface KnownPool {
  readonly id: string;
  readonly name: string;
  readonly guid: string;
  readonly memberVdevGuids: readonly string[];
}

/** What the helper's known-target check knows: Disks by fingerprint, Pools by GUID (helper spec, Known targets). */
export interface KnownTargets {
  readonly disks: readonly KnownDisk[];
  readonly pools: readonly KnownPool[];
}

/** The helper's read of the `disks`, `pools` and `pool_members` tables: no job, run or settings data (platform 0003, 0010). */
export function listKnownTargets(db: Db): KnownTargets {
  const knownDisks = db
    .select({ id: disks.id, usbVendor: disks.usbVendor, usbProduct: disks.usbProduct, usbSerial: disks.usbSerial })
    .from(disks)
    .all();
  const vdevGuids = Map.groupBy(
    db
      .select({ poolId: poolMembers.poolId, vdevGuid: poolMembers.vdevGuid })
      .from(poolMembers)
      .where(isNotNull(poolMembers.vdevGuid))
      .all(),
    (member) => member.poolId,
  );
  const knownPools = db
    .select({ id: pools.id, name: pools.name, guid: pools.guid })
    .from(pools)
    .all()
    .map((pool) => ({
      ...pool,
      memberVdevGuids: (vdevGuids.get(pool.id) ?? []).flatMap((member) => (member.vdevGuid === null ? [] : [member.vdevGuid])),
    }));
  return { disks: knownDisks, pools: knownPools };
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
