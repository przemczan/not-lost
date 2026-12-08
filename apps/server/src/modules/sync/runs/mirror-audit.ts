import type { Db, SyncRunRow } from "@notlost/core";
import type { AuditLog } from "../../audit/audit-log.ts";
import { poolAuditSubject } from "../../audit/pool-subject.ts";

/** A mirror run that deleted files is audited, whatever its status; a dry run deleted nothing. */
export function auditMirrorDeletions(db: Db, audit: Pick<AuditLog, "record">, row: SyncRunRow, deletedPaths: readonly string[]): void {
  const filesDeleted = row.filesDeleted ?? 0;
  if (row.settings?.mirror !== true || row.dryRun || filesDeleted <= 0) return;
  audit.record({
    action: "mirror-delete",
    // A run ends before its Pool can be destroyed (devices 0011), so its Pool is there.
    ...(row.poolId === null ? {} : poolAuditSubject(db, { id: row.poolId, name: row.poolName })),
    result: row.status === "succeeded" ? "succeeded" : "failed",
    detail: mirrorDeleteDetail(row, filesDeleted, deletedPaths),
  });
}

/** The audit screen shows the detail as text: the job, the run, the count and the first paths (sync 0004). */
function mirrorDeleteDetail(row: SyncRunRow, filesDeleted: number, deletedPaths: readonly string[]): string {
  const files = filesDeleted === 1 ? "1 file" : `${filesDeleted} files`;
  const more = filesDeleted > deletedPaths.length ? `, and ${filesDeleted - deletedPaths.length} more` : "";
  return `Run ${row.id} of job "${row.jobName}" deleted ${files}: ${deletedPaths.join(", ")}${more}.`;
}
