import { z } from "zod";

/** The destructive actions the audit log records. Later Tasks add to it. */
export const auditActionSchema = z.enum([
  "snapshot-remove",
  "snapshot-prune",
  "snapshot-protect",
  "snapshot-unprotect",
  "pool-import-anyway",
  "sync-job-delete",
  "mirror-delete",
  "dataset-destroy",
  "zvol-destroy",
  "zvol-shrink",
  "disk-wipe",
  "pool-destroy",
  "mirror-disk-replace",
  "mirror-disk-lost",
  "pool-open-read-only",
  "disk-remove",
  "partition-clear",
  "pool-add",
]);

export type AuditAction = z.infer<typeof auditActionSchema>;

export const auditResultSchema = z.enum(["succeeded", "failed"]);

export type AuditResult = z.infer<typeof auditResultSchema>;

export const auditDiskSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
});

export type AuditDisk = z.infer<typeof auditDiskSchema>;

/** The Pool an entry is about (devices 0006); null on entries written before Pools, and on those about no Pool. */
export const auditPoolSchema = z.strictObject({
  id: z.string(),
  name: z.string(),
});

export type AuditPool = z.infer<typeof auditPoolSchema>;

export const auditEntrySchema = z.strictObject({
  id: z.number().int(),
  /** ISO UTC. */
  at: z.iso.datetime(),
  /** Always the admin account. */
  who: z.string(),
  action: auditActionSchema,
  disk: auditDiskSchema.nullable(),
  pool: auditPoolSchema.nullable(),
  result: auditResultSchema,
  detail: z.string(),
});

export type AuditEntry = z.infer<typeof auditEntrySchema>;

export const AUDIT_PAGE_SIZE = 50;

export const auditQuerySchema = z.strictObject({
  page: z.coerce.number().int().min(1).default(1),
  diskId: z.string().min(1).optional(),
});

export type AuditQuery = z.infer<typeof auditQuerySchema>;

export const auditPageSchema = z.strictObject({
  entries: z.array(auditEntrySchema),
  page: z.number().int().min(1),
  pageCount: z.number().int().min(1),
  /** Every disk with an entry, for the filter. */
  disks: z.array(auditDiskSchema),
});

export type AuditPage = z.infer<typeof auditPageSchema>;

/** `GET /api/audit?page=&diskId=`: entries newest first, 50 per page. */
export const auditRoute = {
  method: "GET",
  path: "/api/audit",
  query: auditQuerySchema,
  response: auditPageSchema,
} as const;
