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
import type { DiskDevices, DiskLeases } from "../disks/index.ts";
import type { RunService } from "../sync/index.ts";
import { previewRemoval, removeSnapshots, setProtection } from "./actions.ts";
import { createSnapshotHook } from "./after-run.ts";
import { DiskMutex } from "./disk-mutex.ts";
import type { AwakeDisk, SnapshotEnv } from "./env.ts";
import { toSnapshotError } from "./errors.ts";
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
  writeDiskRetention,
} from "./retention.ts";
import { SnapshotError, type RetentionService, type SnapshotService, type ViewedProvider } from "./types.ts";

export interface SnapshotServiceOptions {
  readonly database: Database;
  readonly helper: HelperClient;
  readonly disks: Pick<DiskDevices, "requireAwake"> & { readonly leases: Pick<DiskLeases, "touchHand"> };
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
      mutex: new DiskMutex(),
      viewed: (diskId) => this.#viewed(diskId),
    };
    this.retention = this.#retentionApi();
    options.runs?.registerAfterRun("snapshots", createSnapshotHook(this.#env));
  }

  listDatasets(diskId: string): Promise<DatasetSummary[]> {
    return this.#act(diskId, { touch: false }, async (disk) => {
      const datasets = await readPoolDatasets(this.#env.helper, disk.pool);
      const snapshots = await readPoolSnapshots(this.#env.helper, disk.pool);
      const policies = readPolicies(this.#env, diskId);
      const lastTargets = listJobDestinations(this.#env.db, diskId).map((job) => ({
        job: { id: job.id, name: job.name },
        dataset: lastEndedRunForJob(this.#env.db, job.id)?.snapshotDataset ?? null,
      }));
      return datasets.map((dataset): DatasetSummary => {
        const effective = effectivePolicy(policies, pathOf(dataset.name, disk.pool));
        return {
          name: dataset.name,
          path: pathOf(dataset.name, disk.pool),
          type: dataset.type,
          mountpoint: dataset.mounted ? dataset.mountpoint : null,
          browsable: isBrowsable(dataset),
          snapshotCount: snapshots.filter((snapshot) => snapshot.dataset === dataset.name).length,
          retention: {
            source: effective.source,
            from: effective.fromPath === null ? null : datasetOf(effective.fromPath, disk.pool),
            policy: effective.policy,
          },
          jobs: lastTargets.filter((last) => last.dataset === dataset.name).map((last) => last.job),
        };
      });
    });
  }

  list(diskId: string, scope: { readonly dataset?: string }): Promise<SnapshotList> {
    const dataset = scope.dataset ?? null;
    return this.#act(diskId, { touch: false }, async (disk) => {
      if (dataset !== null) existingPath(await readPoolDatasets(this.#env.helper, disk.pool), disk.pool, dataset);
      return { scope: { dataset }, snapshots: await this.#summaries(disk, dataset) };
    });
  }

  async create(diskId: string, body: CreateSnapshotBody): Promise<SnapshotSummary> {
    const label = checkedLabel(body.label);
    return await this.#act(diskId, { touch: true }, async (disk) => {
      existingPath(await readPoolDatasets(this.#env.helper, disk.pool), disk.pool, body.dataset);
      const name = snapshotName("manual", this.#env.clock());
      await this.#env.helper.call("zfs.snapshot", { dataset: body.dataset, name, ...(label === null ? {} : { label }) });
      const created = (await this.#summaries(disk, body.dataset)).find((summary) => summary.name === name);
      if (created === undefined) throw new SnapshotError("zfs-failed", `The snapshot ${body.dataset}@${name} was taken but is not listed.`);
      return created;
    });
  }

  previewRemoval(diskId: string, request: SnapshotNamesBody): ReturnType<SnapshotService["previewRemoval"]> {
    return this.#act(diskId, { touch: true }, (disk) => previewRemoval(this.#env, disk, request));
  }

  remove(diskId: string, request: SnapshotNamesBody): ReturnType<SnapshotService["remove"]> {
    return this.#act(diskId, { touch: true }, (disk) => removeSnapshots(this.#env, disk, request));
  }

  protect(diskId: string, request: SnapshotNamesBody): ReturnType<SnapshotService["protect"]> {
    return this.#act(diskId, { touch: true }, (disk) => setProtection(this.#env, disk, request, true));
  }

  unprotect(diskId: string, request: SnapshotNamesBody): ReturnType<SnapshotService["unprotect"]> {
    return this.#act(diskId, { touch: true }, (disk) => setProtection(this.#env, disk, request, false));
  }

  registerViewedProvider(provider: ViewedProvider): () => void {
    // Each registration is its own, even of the same function.
    const own: ViewedProvider = (diskId) => provider(diskId);
    this.#providers.add(own);
    return () => {
      this.#providers.delete(own);
    };
  }

  #viewed(diskId: string): ReadonlySet<string> {
    if (this.#providers.size === 0) return NOTHING_VIEWED;
    const names = new Set<string>();
    for (const provider of this.#providers) for (const name of provider(diskId)) names.add(name);
    return names;
  }

  /** The rows of a scope: the whole disk (`dataset` null) or one dataset's own. */
  async #summaries(disk: AwakeDisk, dataset: string | null): Promise<SnapshotSummary[]> {
    const groups = groupSnapshots(await readPoolSnapshots(this.#env.helper, disk.pool), dataset);
    const viewed = this.#viewed(disk.diskId);
    const summaries: SnapshotSummary[] = [];
    for (const group of groups) {
      summaries.push(toSummary(group, await protectionOf(this.#env.helper, group), isViewed(group, viewed)));
    }
    return summaries;
  }

  /**
   * A request on an awake disk: it touches the hand lease when asked, and its helper calls run under the disk's mutex.
   * Whatever it throws comes out as a `SnapshotError`.
   */
  async #act<T>(diskId: string, options: { readonly touch: boolean }, work: (disk: AwakeDisk) => Promise<T>): Promise<T> {
    let pool: string | null = null;
    try {
      const disk: AwakeDisk = { diskId, pool: this.#disks.requireAwake(diskId).poolName };
      pool = disk.pool;
      if (options.touch) this.#disks.leases.touchHand(diskId);
      return await this.#env.mutex.run(diskId, () => work(disk));
    } catch (error) {
      throw toSnapshotError(error, pool);
    }
  }

  #retentionApi(): RetentionService {
    const env = this.#env;
    return {
      get: (diskId) => readRetentionSettings(env, diskId),
      save: (diskId, policy, options) => writeDiskRetention(env, diskId, policy, options),
      saveDataset: (diskId, dataset, policy, options) =>
        this.#act(diskId, { touch: true }, (disk) => writeDatasetRetention(env, disk, dataset, policy, options)),
      preview: async (diskId, body) => {
        readPolicies(env, diskId);
        try {
          return await this.#act(diskId, { touch: true }, (disk) => previewRetention(env, disk, body));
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
