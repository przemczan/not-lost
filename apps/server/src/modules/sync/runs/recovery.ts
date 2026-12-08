import type { Db, SyncRunRow } from "@notlost/core";
import { listRunsWithStatus } from "@notlost/core";
import type { HelperClient } from "../../../helper/index.ts";
import type { RunLogger } from "./env.ts";

/** What a start does with the runs the last one left queued or running. */
export interface RecoveryPlan {
  /** Back into their Pools' queues. */
  readonly queued: readonly SyncRunRow[];
  /** Running rows whose copy the helper still has, running or finished: attach and carry on. */
  readonly attach: readonly (SyncRunRow & { readonly helperHandle: string })[];
  /** Running rows with no copy to go back to: `interrupted`. */
  readonly interrupted: readonly SyncRunRow[];
}

function hasHandle(row: SyncRunRow): row is SyncRunRow & { readonly helperHandle: string } {
  return row.helperHandle !== null;
}

/** The handles the helper still keeps, or null when it can't be asked: attaching then decides, with its retries. */
async function knownHandles(helper: HelperClient, logger: RunLogger): Promise<ReadonlySet<string> | null> {
  try {
    const { runs } = await helper.call("rsync.list", {});
    return new Set(runs.map((run) => run.handle));
  } catch (error) {
    logger.warn({ err: error }, "The helper's runs could not be listed; attaching to each instead");
    return null;
  }
}

export async function planRecovery(db: Db, helper: HelperClient, logger: RunLogger): Promise<RecoveryPlan> {
  const rows = listRunsWithStatus(db, ["queued", "running"]);
  const running = rows.filter((row) => row.status === "running");
  const withHandle = running.filter(hasHandle);
  const known = withHandle.length > 0 ? await knownHandles(helper, logger) : null;
  const attach = withHandle.filter((row) => known === null || known.has(row.helperHandle));
  const attached = new Set(attach.map((row) => row.id));
  return {
    queued: rows.filter((row) => row.status === "queued"),
    attach,
    interrupted: running.filter((row) => !attached.has(row.id)),
  };
}
