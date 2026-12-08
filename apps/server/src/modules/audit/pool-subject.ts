import type { Db } from "@notlost/core";
import { getDisk, listPoolMembers } from "@notlost/core";
import type { AuditRecord } from "./audit-log.ts";

/**
 * What an audit entry about a Pool names (devices 0006): the Pool, and its first added Disk, so the audit page's Disk
 * filter still finds it. The Pool's name is the caller's, such as the one a run copied when it was queued.
 */
export function poolAuditSubject(db: Db, pool: { readonly id: string; readonly name: string }): Pick<AuditRecord, "disk" | "pool"> {
  const subject = { pool: { id: pool.id, name: pool.name } };
  const diskId = listPoolMembers(db, pool.id).find((member) => member.diskId !== null)?.diskId;
  const disk = diskId === undefined || diskId === null ? undefined : getDisk(db, diskId);
  return disk === undefined ? subject : { ...subject, disk: { id: disk.id, name: disk.label } };
}
