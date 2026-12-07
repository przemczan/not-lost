import type { ActionResult, AuditAction } from "@notlost/contracts";
import { getDisk, type Db } from "@notlost/core";
import type { Clock } from "../../clock.ts";
import { HelperError, type HelperClient } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import type { DiskMutex } from "./disk-mutex.ts";
import { isPoolGone, messageOf } from "./errors.ts";

/** What the snapshot parts share. Every helper call of a disk goes through `mutex`. */
export interface SnapshotEnv {
  readonly db: Db;
  readonly helper: HelperClient;
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: Clock;
  readonly mutex: DiskMutex;
  viewed(diskId: string): ReadonlySet<string>;
}

/** The disk an action works on, with its pool known awake. */
export interface Target {
  readonly diskId: string;
  readonly pool: string;
}

/**
 * Whether a failure stops the whole request rather than one snapshot: the helper is gone or busy, the pool went away,
 * or something unexpected.
 */
export function stopsRequest(error: unknown, pool: string): boolean {
  return !(error instanceof HelperError) || error.code === "Busy" || isPoolGone(error, pool);
}

/** One snapshot of a real destroy, never `-R`; a refusal is its result with ZFS's message. */
export async function destroyOne(helper: HelperClient, pool: string, name: string): Promise<ActionResult> {
  const { results } = await helper.call("zfs.destroySnapshots", { pool, names: [name], dryRun: false });
  const result = results.find((candidate) => candidate.name === name);
  if (result === undefined) return { name, ok: false, message: "The helper did not answer for this snapshot." };
  return { name, ok: result.ok, message: result.ok ? null : (result.message ?? "ZFS refused it.") };
}

/** The audit entry of one request or prune: every snapshot with its result (platform 0002). */
export function auditResults(
  env: SnapshotEnv,
  target: Target,
  entry: { readonly action: AuditAction; readonly done: string; readonly results: readonly ActionResult[]; readonly stopped?: unknown },
): void {
  const label = getDisk(env.db, target.diskId)?.label ?? target.diskId;
  const each = entry.results.map((result) =>
    result.ok ? `${result.name}: ${entry.done}` : `${result.name}: failed: ${result.message ?? ""}`,
  );
  const stopped = entry.stopped === undefined ? "" : ` Stopped: ${messageOf(entry.stopped)}`;
  env.audit.record({
    action: entry.action,
    disk: { id: target.diskId, name: label },
    result: entry.stopped === undefined && entry.results.every((result) => result.ok) ? "succeeded" : "failed",
    detail: `Pool ${target.pool}: ${each.join("; ")}.${stopped}`,
  });
}
