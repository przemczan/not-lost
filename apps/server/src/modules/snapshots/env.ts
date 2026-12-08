import { snapshotKindOf, type ActionResult, type AuditAction } from "@notlost/contracts";
import type { Db } from "@notlost/core";
import type { Clock } from "../../clock.ts";
import { HelperError, type HelperClient } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import { poolAuditSubject } from "../audit/pool-subject.ts";
import type { PoolMutex } from "./pool-mutex.ts";
import { isPoolGone, messageOf } from "./errors.ts";
import { fullNameOf } from "./listing.ts";

/** What the snapshot parts share. Every helper call of a Pool goes through `mutex`. */
export interface SnapshotEnv {
  readonly db: Db;
  readonly helper: HelperClient;
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: Clock;
  readonly mutex: PoolMutex;
  /** Each as its full `dataset@name`. */
  viewed(poolId: string): ReadonlySet<string>;
}

/** The Pool a request works on, known imported: its id and the name it is imported under. */
export interface ImportedPool {
  readonly poolId: string;
  readonly pool: string;
}

/** One `dataset@name` a request or a prune acts on. */
export interface DatasetSnapshot {
  readonly dataset: string;
  readonly name: string;
}

/**
 * Whether a failure stops the whole request rather than one snapshot: the helper is gone or busy, the pool went away,
 * or something unexpected.
 */
export function stopsRequest(error: unknown, pool: string): boolean {
  return !(error instanceof HelperError) || error.code === "Busy" || isPoolGone(error, pool);
}

/** One `dataset@name` of a real destroy, in its own helper call, never `-r` or `-R`; a refusal is its result. */
export async function destroyOne(helper: HelperClient, target: DatasetSnapshot): Promise<ActionResult> {
  const { dataset, name } = target;
  const { results } = await helper.call("zfs.destroySnapshots", { targets: [{ dataset, name }], dryRun: false });
  const result = results.find((candidate) => candidate.dataset === dataset && candidate.name === name);
  if (result === undefined) return { dataset, name, ok: false, message: "The helper did not answer for this snapshot." };
  return { dataset, name, ok: result.ok, message: result.ok ? null : (result.message ?? "ZFS refused it.") };
}

/**
 * The audit entry of one request or prune (platform 0002, snapshots 0005): each `dataset@name` with its result, an
 * Other one marked "not made by NotLost". A result that is ok with a message, such as one passed over, says that.
 */
export function auditResults(
  env: SnapshotEnv,
  pool: ImportedPool,
  entry: { readonly action: AuditAction; readonly done: string; readonly results: readonly ActionResult[]; readonly stopped?: unknown },
): void {
  const each = entry.results.map((result) => {
    const target = `${fullNameOf(result)}${snapshotKindOf(result.name) === "other" ? " (not made by NotLost)" : ""}`;
    if (!result.ok) return `${target}: failed: ${result.message ?? ""}`;
    return `${target}: ${result.message ?? entry.done}`;
  });
  const stopped = entry.stopped === undefined ? "" : ` Stopped: ${messageOf(entry.stopped)}`;
  env.audit.record({
    action: entry.action,
    ...poolAuditSubject(env.db, { id: pool.poolId, name: pool.pool }),
    result: entry.stopped === undefined && entry.results.every((result) => result.ok) ? "succeeded" : "failed",
    detail: `${each.join("; ")}.${stopped}`,
  });
}
