import type { AuditAction } from "@notlost/contracts";

/** What each recorded action is called on screen; the one place the audit log's wording lives. */
export const auditActionLabels: Record<AuditAction, string> = {
  "snapshot-remove": "Remove snapshot",
  "snapshot-prune": "Prune snapshots",
  "snapshot-protect": "Protect snapshot",
  "snapshot-unprotect": "Unprotect snapshot",
  "pool-import-anyway": "Import anyway",
  "sync-job-delete": "Delete sync job",
  "mirror-delete": "Delete mirrored files",
  "dataset-destroy": "Destroy dataset",
  "zvol-destroy": "Destroy zvol",
  "zvol-shrink": "Shrink zvol",
  "disk-wipe": "Wipe disk",
  "disk-remove": "Remove disk",
  "pool-destroy": "Destroy pool",
  "mirror-disk-replace": "Replace mirror disk",
  "mirror-disk-lost": "Mark mirror disk lost",
  "pool-open-read-only": "Open stale disk read-only",
  "partition-clear": "Clear destroyed pool's label",
  "pool-add": "Add a pool",
};
