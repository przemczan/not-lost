import {
  AUDIT_PAGE_SIZE,
  auditActionSchema,
  auditResultSchema,
  type AuditAction,
  type AuditDisk,
  type AuditEntry,
  type AuditPage,
  type AuditPool,
  type AuditResult,
} from "@notlost/contracts";
import type { Database } from "@notlost/core";
import { asc, auditEntries, count, desc, eq, inArray, isNotNull, max } from "@notlost/core";

import type { FastifyBaseLogger } from "fastify";
import type { Clock } from "../../clock.ts";

export interface AuditRecord {
  readonly action: AuditAction;
  readonly disk?: AuditDisk;
  readonly pool?: AuditPool;
  readonly result: AuditResult;
  readonly detail: string;
}

export interface AuditListQuery {
  readonly page: number;
  readonly diskId?: string | undefined;
}

/** The append-only record of destructive actions. The admin is the only user, so `who` is always "admin". */
export class AuditLog {
  readonly #database: Database;
  readonly #clock: Clock;
  readonly #logger: FastifyBaseLogger;

  constructor(database: Database, clock: Clock, logger: FastifyBaseLogger) {
    this.#database = database;
    this.#clock = clock;
    this.#logger = logger;
  }

  record(entry: AuditRecord): void {
    const at = this.#clock().toISOString();
    this.#database.db
      .insert(auditEntries)
      .values({
        at,
        who: "admin",
        action: entry.action,
        diskId: entry.disk?.id ?? null,
        diskName: entry.disk?.name ?? null,
        poolId: entry.pool?.id ?? null,
        poolName: entry.pool?.name ?? null,
        result: entry.result,
        detail: entry.detail,
      })
      .run();
    this.#logger.info(
      { audit: { at, action: entry.action, disk: entry.disk, pool: entry.pool, result: entry.result } },
      "Audit entry recorded",
    );
  }

  list(query: AuditListQuery): AuditPage {
    const { db } = this.#database;
    const filter = query.diskId === undefined ? undefined : eq(auditEntries.diskId, query.diskId);
    const total = db.select({ value: count() }).from(auditEntries).where(filter).get()?.value ?? 0;
    const rows = db
      .select()
      .from(auditEntries)
      .where(filter)
      .orderBy(desc(auditEntries.at), desc(auditEntries.id))
      .limit(AUDIT_PAGE_SIZE)
      .offset((query.page - 1) * AUDIT_PAGE_SIZE)
      .all();
    return {
      entries: rows.map((row): AuditEntry => ({
        id: row.id,
        at: row.at,
        who: row.who,
        action: auditActionSchema.parse(row.action),
        disk: row.diskId === null ? null : { id: row.diskId, name: row.diskName ?? row.diskId },
        pool: row.poolId === null ? null : { id: row.poolId, name: row.poolName ?? row.poolId },
        result: auditResultSchema.parse(row.result),
        detail: row.detail,
      })),
      page: query.page,
      pageCount: Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE)),
      disks: this.#disks(),
    };
  }

  /** Each disk with an entry, under the name its latest entry gave it. */
  #disks(): AuditDisk[] {
    const { db } = this.#database;
    const latest = db
      .select({ id: max(auditEntries.id) })
      .from(auditEntries)
      .where(isNotNull(auditEntries.diskId))
      .groupBy(auditEntries.diskId);
    return db
      .select({ id: auditEntries.diskId, name: auditEntries.diskName })
      .from(auditEntries)
      .where(inArray(auditEntries.id, latest))
      .orderBy(asc(auditEntries.diskName))
      .all()
      .flatMap((row) => (row.id === null ? [] : [{ id: row.id, name: row.name ?? row.id }]));
  }
}
