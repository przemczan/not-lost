import { snapshotLabelSchema, type CreateSnapshotBody, type SnapshotList, type SnapshotSummary } from "@notlost/contracts";
import type { Database } from "@notlost/core";
import type { Clock } from "../../clock.ts";
import type { HelperClient } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import type { DiskDevices, DiskLeases } from "../disks/index.ts";
import type { RunService } from "../sync/index.ts";
import { previewRemoval, removeSnapshots, setProtection } from "./actions.ts";
import { createSnapshotHook } from "./after-run.ts";
import { DiskMutex } from "./disk-mutex.ts";
import type { SnapshotEnv, Target } from "./env.ts";
import { toSnapshotError } from "./errors.ts";
import { protectionOf, readSnapshots, snapshotName, toSummary } from "./listing.ts";
import { previewRetention, readRetention, writeRetention } from "./retention.ts";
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

/** `services.snapshots` (snapshots 0001–0004). */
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

  list(diskId: string): Promise<SnapshotList> {
    return this.#act(diskId, { touch: false }, async (target) => ({ snapshots: await this.#summaries(target) }));
  }

  async create(diskId: string, body: CreateSnapshotBody): Promise<SnapshotSummary> {
    const label = checkedLabel(body.label);
    return await this.#act(diskId, { touch: true }, async (target) => {
      const name = snapshotName("manual", this.#env.clock());
      await this.#env.helper.call("zfs.snapshot", { pool: target.pool, name, ...(label === null ? {} : { label }) });
      const created = (await this.#summaries(target)).find((summary) => summary.name === name);
      if (created === undefined) throw new SnapshotError("zfs-failed", `The snapshot ${name} was taken but is not listed.`);
      return created;
    });
  }

  previewRemoval(diskId: string, names: readonly string[]): ReturnType<SnapshotService["previewRemoval"]> {
    return this.#act(diskId, { touch: true }, (target) => previewRemoval(this.#env, target, names));
  }

  remove(diskId: string, names: readonly string[]): ReturnType<SnapshotService["remove"]> {
    return this.#act(diskId, { touch: true }, (target) => removeSnapshots(this.#env, target, names));
  }

  protect(diskId: string, names: readonly string[]): ReturnType<SnapshotService["protect"]> {
    return this.#act(diskId, { touch: true }, (target) => setProtection(this.#env, target, names, true));
  }

  unprotect(diskId: string, names: readonly string[]): ReturnType<SnapshotService["unprotect"]> {
    return this.#act(diskId, { touch: true }, (target) => setProtection(this.#env, target, names, false));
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

  async #summaries(target: Target): Promise<SnapshotSummary[]> {
    const groups = await readSnapshots(this.#env.helper, target.pool);
    const viewed = this.#viewed(target.diskId);
    const summaries: SnapshotSummary[] = [];
    for (const group of groups) {
      summaries.push(toSummary(group, await protectionOf(this.#env.helper, target.pool, group), viewed.has(group.name)));
    }
    return summaries;
  }

  /**
   * A request on an awake disk: it touches the hand lease when asked, and its helper calls run under the disk's mutex.
   * Whatever it throws comes out as a `SnapshotError`.
   */
  async #act<T>(diskId: string, options: { readonly touch: boolean }, work: (target: Target) => Promise<T>): Promise<T> {
    let pool: string | null = null;
    try {
      const target: Target = { diskId, pool: this.#disks.requireAwake(diskId).poolName };
      pool = target.pool;
      if (options.touch) this.#disks.leases.touchHand(diskId);
      return await this.#env.mutex.run(diskId, () => work(target));
    } catch (error) {
      throw toSnapshotError(error, pool);
    }
  }

  #retentionApi(): RetentionService {
    const env = this.#env;
    return {
      get: (diskId) => readRetention(env, diskId),
      save: (diskId, policy, options) => writeRetention(env, diskId, policy, options),
      preview: async (diskId, policy) => {
        readRetention(env, diskId);
        try {
          return await this.#act(diskId, { touch: true }, (target) => previewRetention(env, target, policy));
        } catch (error) {
          if (error instanceof SnapshotError && error.code === "asleep") return { available: false };
          throw error;
        }
      },
    };
  }
}

/** The route trimmed and checked it already; a caller that skipped the route gets the same rule. Empty is none. */
function checkedLabel(label: string | undefined): string | null {
  const trimmed = label?.trim() ?? "";
  if (trimmed === "") return null;
  return snapshotLabelSchema.parse(trimmed);
}
