import type { CreateDatasetBody, DestroyDatasetBody, DestroyGoes, RenameDatasetBody } from "@notlost/contracts";
import { deleteDatasetRetention, moveDatasetRetention, poolDiskLabels, type Database, type Db } from "@notlost/core";
import type { Clock } from "../../clock.ts";
import type { HelperClient } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import { poolAuditSubject } from "../audit/pool-subject.ts";
import type { AwakePool, DiskDevices } from "../disks/index.ts";
import { isWithin } from "../snapshots/listing.ts";
import { pathOf } from "../snapshots/retention.ts";
import { formatBytes } from "./bytes.ts";
import { commandRan, toDatasetError } from "./errors.ts";
import { DatasetError, type DatasetService } from "./types.ts";

export interface DatasetServiceOptions {
  readonly database: Database;
  readonly helper: HelperClient;
  readonly disks: Pick<DiskDevices, "changePoolDatasets">;
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: Clock;
}

/** `services.datasets` (devices 0008). */
export function createDatasetService(options: DatasetServiceOptions): DatasetService {
  return new Datasets(options);
}

class Datasets implements DatasetService {
  readonly #db: Db;
  readonly #helper: HelperClient;
  readonly #disks: DatasetServiceOptions["disks"];
  readonly #audit: DatasetServiceOptions["audit"];
  readonly #clock: Clock;

  constructor(options: DatasetServiceOptions) {
    this.#db = options.database.db;
    this.#helper = options.helper;
    this.#disks = options.disks;
    this.#audit = options.audit;
    this.#clock = options.clock;
  }

  async create(poolId: string, body: CreateDatasetBody): Promise<void> {
    await this.#change(poolId, { exclusive: false }, async (pool) => {
      requireInPool(body.name, pool);
      await this.#helper.call("dataset.create", { dataset: body.name });
    });
  }

  async rename(poolId: string, body: RenameDatasetBody): Promise<void> {
    await this.#change(poolId, exclusive(body), async (pool) => {
      requireInPool(body.dataset, pool);
      requireInPool(body.newName, pool);
      await this.#helper.call("dataset.rename", { dataset: body.dataset, newName: body.newName });
      // Sync jobs keep their folder (devices 0008): only the policies follow the dataset.
      moveDatasetRetention(this.#db, poolId, pathOf(body.dataset, pool.poolName), pathOf(body.newName, pool.poolName), this.#now());
    });
  }

  async destroy(poolId: string, body: DestroyDatasetBody): Promise<void> {
    await this.#change(poolId, exclusive(body), async (pool) => {
      requireInPool(body.dataset, pool);
      const audited = { pool, dataset: body.dataset, confirmationId: body.confirmation.id };
      let answer;
      try {
        answer = await this.#helper.call("dataset.destroy", { dataset: body.dataset, confirmation: body.confirmation });
      } catch (error) {
        // A refusal before any command writes no entry; a command that failed or timed out does.
        if (commandRan(error)) this.#auditDestroy({ ...audited, outcome: { ok: false, message: error.message, goes: null } });
        throw error;
      }
      if (!answer.ok) {
        const message = answer.message ?? `${body.dataset} could not be destroyed.`;
        this.#auditDestroy({ ...audited, outcome: { ok: false, message, goes: answer.goes } });
        throw new DatasetError("zfs-failed", message);
      }
      deleteDatasetRetention(this.#db, poolId, pathOf(body.dataset, pool.poolName));
      this.#auditDestroy({ ...audited, outcome: { ok: true, goes: answer.goes, reclaimBytes: answer.reclaimBytes } });
    });
  }

  /** The `dataset-destroy` entry: the Pool and its Disks, the full name, what went, the confirmation and the outcome. */
  #auditDestroy(entry: {
    readonly pool: AwakePool;
    readonly dataset: string;
    readonly confirmationId: string;
    readonly outcome: DestroyOutcome;
  }): void {
    const { pool, dataset, confirmationId, outcome } = entry;
    const labels = poolDiskLabels(this.#db, pool.poolId);
    const where = `on pool ${pool.poolName}${labels === "" ? "" : ` (${labels})`}`;
    const confirmation = `Confirmation ${confirmationId}.`;
    const detail = outcome.ok
      ? `Destroyed ${dataset} ${where}: ${goneSummary(outcome.goes)}, ${formatBytes(outcome.reclaimBytes)} freed. ${confirmation}`
      : `Destroying ${dataset} ${where} failed: ${outcome.message}${outcome.goes === null ? "" : ` It was to take ${goneSummary(outcome.goes)}.`} ${confirmation}`;
    this.#audit.record({
      action: "dataset-destroy",
      ...poolAuditSubject(this.#db, { id: pool.poolId, name: pool.poolName }),
      result: outcome.ok ? "succeeded" : "failed",
      detail,
    });
  }

  /** A change on the Pool's queue; whatever it throws comes out as a `DatasetError`. */
  async #change(
    poolId: string,
    options: { readonly exclusive: boolean; readonly endBrowsing?: boolean },
    work: (pool: AwakePool) => Promise<void>,
  ): Promise<void> {
    let name: string | null = null;
    try {
      await this.#disks.changePoolDatasets(poolId, options, async (pool) => {
        name = pool.poolName;
        await work(pool);
      });
    } catch (error) {
      throw toDatasetError(error, name);
    }
  }

  #now(): string {
    return this.#clock().toISOString();
  }
}

type DestroyOutcome =
  | { readonly ok: true; readonly goes: DestroyGoes; readonly reclaimBytes: number }
  /** `goes` is null when the helper's answer never came, as after a timeout. */
  | { readonly ok: false; readonly message: string; readonly goes: DestroyGoes | null };

function exclusive(body: { readonly endBrowsing?: boolean | undefined }): { readonly exclusive: true; readonly endBrowsing?: boolean } {
  return body.endBrowsing === true ? { exclusive: true, endBrowsing: true } : { exclusive: true };
}

/** A name outside the Pool is `invalid-name`: every change stays inside the Pool it was asked on. */
function requireInPool(dataset: string, pool: AwakePool): void {
  if (!isWithin(dataset, pool.poolName)) throw new DatasetError("invalid-name", `${dataset} is not in pool ${pool.poolName}.`);
}

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** "3 datasets, 1 zvol, 42 snapshots": what a destroy takes, the target included. */
export function goneSummary(goes: DestroyGoes): string {
  return [
    counted(goes.datasets.length, "dataset", "datasets"),
    counted(goes.zvols.length, "zvol", "zvols"),
    counted(goes.snapshots.length, "snapshot", "snapshots"),
  ].join(", ");
}
