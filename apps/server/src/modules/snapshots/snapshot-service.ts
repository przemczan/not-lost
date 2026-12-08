import {
  snapshotLabelSchema,
  type CreateSnapshotBody,
  type DatasetSummary,
  type SnapshotList,
  type SnapshotNamesBody,
  type SnapshotSummary,
} from "@notlost/contracts";
import { lastEndedRunForJob, listJobDestinations, type Database } from "@notlost/core";
import type { Clock } from "../../clock.ts";
import type { HelperClient } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import type { DiskDevices, PoolLeases } from "../disks/index.ts";
import type { RunService } from "../sync/index.ts";
import { previewRemoval, removeSnapshots, setProtection } from "./actions.ts";
import { createSnapshotHook } from "./after-run.ts";
import type { ImportedPool, SnapshotEnv } from "./env.ts";
import { toSnapshotError } from "./errors.ts";
import { PoolMutex } from "./pool-mutex.ts";
import {
  groupSnapshots,
  isViewed,
  protectionOf,
  readPoolDatasets,
  readPoolSnapshots,
  snapshotName,
  toSummary,
  type PoolDataset,
} from "./listing.ts";
import {
  datasetOf,
  effectivePolicy,
  existingPath,
  pathOf,
  previewRetention,
  readPolicies,
  readRetentionSettings,
  writeDatasetRetention,
  writePoolRetention,
} from "./retention.ts";
import { jobsCopyingInto } from "./target.ts";
import { SnapshotError, type RetentionService, type SnapshotService, type ViewedProvider } from "./types.ts";

export interface SnapshotServiceOptions {
  readonly database: Database;
  readonly helper: HelperClient;
  readonly disks: Pick<DiskDevices, "requirePoolAwake" | "requirePoolWritable"> & { readonly leases: Pick<PoolLeases, "touchHand"> };
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: Clock;
  /** The run engine the after-run snapshot and prune register on; none in tests of the manual actions alone. */
  readonly runs?: Pick<RunService, "registerAfterRun">;
}

const NOTHING_VIEWED: ReadonlySet<string> = new Set();

/** `services.snapshots` (snapshots 0001–0005). */
export function createSnapshotService(options: SnapshotServiceOptions): SnapshotService {
  return new Snapshots(options);
}

class Snapshots implements SnapshotService {
  readonly retention: RetentionService;
  readonly #disks: SnapshotServiceOptions["disks"];
  readonly #env: SnapshotEnv;
  readonly #providers = new Set<ViewedProvider>();

  constructor(options: SnapshotServiceOptions) {
    this.#disks = options.disks;
    this.#env = {
      db: options.database.db,
      helper: options.helper,
      audit: options.audit,
      clock: options.clock,
      mutex: new PoolMutex(),
      viewed: (poolId) => this.#viewed(poolId),
    };
    this.retention = this.#retentionApi();
    options.runs?.registerAfterRun("snapshots", createSnapshotHook(this.#env));
  }

  listDatasets(poolId: string): Promise<DatasetSummary[]> {
    return this.#act(poolId, { touch: false }, async (pool) => {
      const datasets = await readPoolDatasets(this.#env.helper, pool.pool);
      const snapshots = await readPoolSnapshots(this.#env.helper, pool.pool);
      const policies = readPolicies(this.#env, poolId);
      const jobs = listJobDestinations(this.#env.db, poolId);
      const lastTargets = jobs.map((job) => ({
        job: { id: job.id, name: job.name },
        dataset: lastEndedRunForJob(this.#env.db, job.id)?.snapshotDataset ?? null,
      }));
      const copyingInto = jobsCopyingInto(jobs, datasets, pool.pool);
      return datasets.map((dataset): DatasetSummary => {
        const effective = effectivePolicy(policies, pathOf(dataset.name, pool.pool));
        return {
          name: dataset.name,
          path: pathOf(dataset.name, pool.pool),
          type: dataset.type,
          mountpoint: dataset.mounted ? dataset.mountpoint : null,
          browsable: isBrowsable(dataset),
          snapshotCount: snapshots.filter((snapshot) => snapshot.dataset === dataset.name).length,
          retention: {
            source: effective.source,
            from: effective.fromPath === null ? null : datasetOf(effective.fromPath, pool.pool),
            policy: effective.policy,
          },
          jobs: lastTargets.filter((last) => last.dataset === dataset.name).map((last) => last.job),
          usedBytes: dataset.usedBytes,
          availableBytes: dataset.availableBytes,
          jobsCopyingInto: copyingInto(dataset.name),
          compression: dataset.compression,
          quotaBytes: dataset.quotaBytes,
          sizeBytes: dataset.sizeBytes,
          sparse: dataset.sparse,
          readOnly: dataset.readOnly,
        };
      });
    });
  }

  list(poolId: string, scope: { readonly dataset?: string }): Promise<SnapshotList> {
    const dataset = scope.dataset ?? null;
    return this.#act(poolId, { touch: false }, async (pool) => {
      if (dataset !== null) existingPath(await readPoolDatasets(this.#env.helper, pool.pool), pool.pool, dataset);
      return { scope: { dataset }, snapshots: await this.#summaries(pool, dataset) };
    });
  }

  async create(poolId: string, body: CreateSnapshotBody): Promise<SnapshotSummary> {
    const label = checkedLabel(body.label);
    return await this.#act(poolId, { touch: true, writes: true }, async (pool) => {
      existingPath(await readPoolDatasets(this.#env.helper, pool.pool), pool.pool, body.dataset);
      const name = snapshotName("manual", this.#env.clock());
      await this.#env.helper.call("zfs.snapshot", { dataset: body.dataset, name, ...(label === null ? {} : { label }) });
      const created = (await this.#summaries(pool, body.dataset)).find((summary) => summary.name === name);
      if (created === undefined) throw new SnapshotError("zfs-failed", `The snapshot ${body.dataset}@${name} was taken but is not listed.`);
      return created;
    });
  }

  previewRemoval(poolId: string, request: SnapshotNamesBody): ReturnType<SnapshotService["previewRemoval"]> {
    return this.#act(poolId, { touch: true }, (pool) => previewRemoval(this.#env, pool, request));
  }

  remove(poolId: string, request: SnapshotNamesBody): ReturnType<SnapshotService["remove"]> {
    return this.#act(poolId, { touch: true, writes: true }, (pool) => removeSnapshots(this.#env, pool, request));
  }

  protect(poolId: string, request: SnapshotNamesBody): ReturnType<SnapshotService["protect"]> {
    return this.#act(poolId, { touch: true, writes: true }, (pool) => setProtection(this.#env, pool, request, true));
  }

  unprotect(poolId: string, request: SnapshotNamesBody): ReturnType<SnapshotService["unprotect"]> {
    return this.#act(poolId, { touch: true, writes: true }, (pool) => setProtection(this.#env, pool, request, false));
  }

  registerViewedProvider(provider: ViewedProvider): () => void {
    // Each registration is its own, even of the same function.
    const own: ViewedProvider = (poolId) => provider(poolId);
    this.#providers.add(own);
    return () => {
      this.#providers.delete(own);
    };
  }

  #viewed(poolId: string): ReadonlySet<string> {
    if (this.#providers.size === 0) return NOTHING_VIEWED;
    const names = new Set<string>();
    for (const provider of this.#providers) for (const name of provider(poolId)) names.add(name);
    return names;
  }

  /** The rows of a scope: the whole Pool (`dataset` null) or one dataset's own. */
  async #summaries(pool: ImportedPool, dataset: string | null): Promise<SnapshotSummary[]> {
    const groups = groupSnapshots(await readPoolSnapshots(this.#env.helper, pool.pool), dataset);
    const viewed = this.#viewed(pool.poolId);
    const summaries: SnapshotSummary[] = [];
    for (const group of groups) {
      summaries.push(toSummary(group, await protectionOf(this.#env.helper, group), isViewed(group, viewed)));
    }
    return summaries;
  }

  /**
   * A request on an imported Pool: it touches the hand lease when asked, and its helper calls run under the Pool's mutex.
   * One that `writes` is refused while the Pool is open read-only (devices 0012). Whatever it throws comes out as a
   * `SnapshotError`.
   */
  async #act<T>(
    poolId: string,
    options: { readonly touch: boolean; readonly writes?: true },
    work: (pool: ImportedPool) => Promise<T>,
  ): Promise<T> {
    let name: string | null = null;
    try {
      const pool: ImportedPool = { poolId, pool: this.#disks.requirePoolAwake(poolId).poolName };
      name = pool.pool;
      if (options.writes === true) this.#disks.requirePoolWritable(poolId);
      if (options.touch) this.#disks.leases.touchHand(poolId);
      return await this.#env.mutex.run(poolId, () => work(pool));
    } catch (error) {
      throw toSnapshotError(error, name);
    }
  }

  #retentionApi(): RetentionService {
    const env = this.#env;
    return {
      get: (poolId) => readRetentionSettings(env, poolId),
      save: (poolId, policy, options) => writePoolRetention(env, poolId, policy, options),
      saveDataset: (poolId, dataset, policy, options) =>
        this.#act(poolId, { touch: true }, (pool) => writeDatasetRetention(env, pool, dataset, policy, options)),
      preview: async (poolId, body) => {
        readPolicies(env, poolId);
        try {
          return await this.#act(poolId, { touch: true }, (pool) => previewRetention(env, pool, body));
        } catch (error) {
          if (error instanceof SnapshotError && error.code === "asleep") return { available: false };
          throw error;
        }
      },
    };
  }
}

/** A mounted, unencrypted filesystem that may mount: it can be a browse scope (browse 0006). */
function isBrowsable(dataset: PoolDataset): boolean {
  return dataset.type === "filesystem" && dataset.mounted && dataset.canMount !== "off" && !dataset.encrypted;
}

/** The route trimmed and checked it already; a caller that skipped the route gets the same rule. Empty is none. */
function checkedLabel(label: string | undefined): string | null {
  const trimmed = label?.trim() ?? "";
  if (trimmed === "") return null;
  return snapshotLabelSchema.parse(trimmed);
}
