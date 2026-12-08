import type { ConfirmationArgument, DestroyedPoolDisk } from "@notlost/contracts";
import type { PoolRow } from "@notlost/core";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import type { AuditRecord } from "../audit/audit-log.ts";
import { poolAuditSubject } from "../audit/pool-subject.ts";
import { formatBytes } from "../datasets/bytes.ts";
import type { DevicesCore } from "./devices-core.ts";
import { disksOfPool } from "./links.ts";
import { PoolDestroyError } from "./types.ts";

const confirmationReasons = ["confirmation-required", "confirmation-mismatch", "confirmation-expired", "confirmation-stale"] as const;

/**
 * The `pool-destroy` entry of an added Pool (devices 0011): the Pool and its first Disk as its subject, and a detail
 * with what the confirmation showed, read from the stored Pool before its rows go.
 */
export class PoolDestroyAudit {
  readonly #core: DevicesCore;
  readonly #subject: Pick<AuditRecord, "disk" | "pool">;
  readonly #what: string;
  readonly #forgotten: string;
  readonly #confirmed: string;

  constructor(core: DevicesCore, pool: PoolRow, disksForgotten: readonly DestroyedPoolDisk[], confirmation: ConfirmationArgument) {
    this.#core = core;
    this.#subject = poolAuditSubject(core.db, pool);
    const labels = disksOfPool(core.db, pool.id).map((disk) => disk.label);
    const on = labels.length === 0 ? "" : ` on ${labels.join(" and ")}`;
    this.#what = `pool ${pool.name} (GUID ${pool.guid}, ${poolFacts(pool)})${on}`;
    this.#forgotten =
      disksForgotten.length === 0
        ? ""
        : ` Forgot ${disksForgotten.map((disk) => disk.label).join(" and ")}, left with no pool, so Prepare a disk can use ${disksForgotten.length === 1 ? "it" : "them"} again.`;
    this.#confirmed = ` Confirmation ${confirmation.id}.`;
  }

  record(outcome: { readonly ok: true } | { readonly ok: false; readonly message: string }): void {
    const detail = outcome.ok
      ? `Destroyed ${this.#what}.${this.#forgotten}${this.#confirmed}`
      : `Destroying ${this.#what} failed: ${outcome.message}${this.#confirmed}`;
    this.#core.audit.record({ action: "pool-destroy", ...this.#subject, result: outcome.ok ? "succeeded" : "failed", detail });
  }
}

/** "mirror, 1.2 TB, 300 GB used": the stored facts the confirmation's preview showed. */
function poolFacts(pool: PoolRow): string {
  const size = pool.sizeBytes === null ? "size unknown" : formatBytes(pool.sizeBytes);
  const used = pool.allocatedBytes === null ? "" : `, ${formatBytes(pool.allocatedBytes)} used`;
  return `${pool.layout}, ${size}${used}`;
}

/** A helper's refusal before any host command, as the route answers it; anything else is rethrown as it is. */
export function toPoolDestroyError(error: unknown): unknown {
  if (error instanceof PoolDestroyError) return error;
  const options = { cause: error };
  if (error instanceof HelperUnavailable) return new PoolDestroyError("helper-unavailable", "The helper cannot be reached.", options);
  if (!(error instanceof HelperError)) return error;
  switch (error.code) {
    case "NotAllowed": {
      const reason = error.reason;
      if (reason === "target-in-use") return new PoolDestroyError("target-in-use", error.message, options);
      // The helper checks again that the Pool is not open read-only (devices 0012).
      if (reason === "pool-read-only") return new PoolDestroyError("read-only", error.message, options);
      const confirmationReason = confirmationReasons.find((candidate) => candidate === reason);
      if (confirmationReason !== undefined) return new PoolDestroyError(confirmationReason, error.message, options);
      // A system pool, or one the helper doesn't take as on a known disk.
      return new PoolDestroyError("target-system", error.message, options);
    }
    case "NotFound":
      // The host has no such pool imported: it was exported or pulled since the checks.
      return new PoolDestroyError("asleep", error.message, options);
    case "Busy":
      return new PoolDestroyError("busy", error.message, options);
    default:
      return error;
  }
}
