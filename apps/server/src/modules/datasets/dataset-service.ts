import type {
  CreateDatasetBody,
  DatasetPropertiesResponse,
  DestroyDatasetBody,
  DestroyGoes,
  RenameDatasetBody,
  SetDatasetPropertiesBody,
} from "@notlost/contracts";
import { deleteDatasetRetention, listJobDestinations, moveDatasetRetention, poolDiskLabels, type Database, type Db } from "@notlost/core";
import type { Clock } from "../../clock.ts";
import type { HelperClient } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import { poolAuditSubject } from "../audit/pool-subject.ts";
import type { AwakePool, DatasetChangeOptions, DiskDevices } from "../disks/index.ts";
import { isWithin, readPoolDatasets, type PoolDataset } from "../snapshots/listing.ts";
import { pathOf } from "../snapshots/retention.ts";
import { jobsCopyingInto } from "../snapshots/target.ts";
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
    await this.#change(poolId, { refusedBy: "nothing" }, async (pool) => {
      requireInPool(body.name, pool);
      await this.#helper.call("dataset.create", {
        dataset: body.name,
        ...(body.properties === undefined ? {} : { properties: body.properties }),
      });
    });
  }

  getProperties(poolId: string, dataset: string): Promise<DatasetPropertiesResponse> {
    return this.#change(poolId, { refusedBy: "nothing", readsOnly: true }, (pool) => this.#readProperties(pool, dataset));
  }

  setProperties(poolId: string, body: SetDatasetPropertiesBody): Promise<DatasetPropertiesResponse> {
    const { dataset, changes } = body;
    // Moving a mount pulls it from under a run and a browse session; read-only stops a run's writes (devices 0009).
    const refusedBy = changes.mountpoint !== undefined ? "runs-and-browsing" : changes.readOnly !== undefined ? "runs" : "nothing";
    return this.#change(poolId, { refusedBy, ...endBrowsing(body) }, async (pool) => {
      await this.#listed(pool, dataset);
      await this.#helper.call("dataset.setProperties", { dataset, changes });
      // Read again: what the host made of the change, and where the jobs' folders fall now.
      return await this.#readProperties(pool, dataset);
    });
  }

  async rename(poolId: string, body: RenameDatasetBody): Promise<void> {
    await this.#change(poolId, { refusedBy: "runs-and-browsing", ...endBrowsing(body) }, async (pool) => {
      requireInPool(body.dataset, pool);
      requireInPool(body.newName, pool);
      await this.#helper.call("dataset.rename", { dataset: body.dataset, newName: body.newName });
      // Sync jobs keep their folder (devices 0008): only the policies follow the dataset.
      moveDatasetRetention(this.#db, poolId, pathOf(body.dataset, pool.poolName), pathOf(body.newName, pool.poolName), this.#now());
    });
  }

  async destroy(poolId: string, body: DestroyDatasetBody): Promise<void> {
    await this.#change(poolId, { refusedBy: "runs-and-browsing", ...endBrowsing(body) }, async (pool) => {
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

  /** The dataset's row of the Pool's `zfs list`, with every row; `not-found` when it isn't one of the Pool's. */
  async #listed(pool: AwakePool, dataset: string): Promise<{ readonly row: PoolDataset; readonly datasets: PoolDataset[] }> {
    const datasets = await readPoolDatasets(this.#helper, pool.poolName);
    const row = datasets.find((candidate) => candidate.name === dataset);
    if (row === undefined) throw new DatasetError("not-found", `Dataset ${dataset} does not exist.`);
    return { row, datasets };
  }

  async #readProperties(pool: AwakePool, dataset: string): Promise<DatasetPropertiesResponse> {
    const { row, datasets } = await this.#listed(pool, dataset);
    const { properties, compressionAlgorithms } = await this.#helper.call("dataset.getProperties", { dataset });
    const jobs = listJobDestinations(this.#db, pool.poolId);
    return { type: row.type, properties, compressionAlgorithms, jobsCopyingInto: jobsCopyingInto(jobs, datasets, pool.poolName)(dataset) };
  }

  /** A change or a read on the Pool's queue; whatever it throws comes out as a `DatasetError`. */
  async #change<T>(poolId: string, options: DatasetChangeOptions, work: (pool: AwakePool) => Promise<T>): Promise<T> {
    let name: string | null = null;
    try {
      return await this.#disks.changePoolDatasets(poolId, options, async (pool) => {
        name = pool.poolName;
        return await work(pool);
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

function endBrowsing(body: { readonly endBrowsing?: boolean | undefined }): { readonly endBrowsing?: true } {
  return body.endBrowsing === true ? { endBrowsing: true } : {};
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
