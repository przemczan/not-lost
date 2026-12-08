import type { HelperClient } from "../../helper/index.ts";
import { DiskHarness, type KnownDisk, type KnownDiskSeed } from "../disks/test-kit.ts";
import type { AfterRunContext, AfterRunHook, AfterRunOutcome } from "../sync/index.ts";
import { createSnapshotService } from "./snapshot-service.ts";
import type { SnapshotService } from "./types.ts";

export interface SnapshotSeed {
  readonly name: string;
  /** ISO UTC. */
  readonly createdAt: string;
  /** Per dataset. */
  readonly usedBytes?: number;
  readonly label?: string | null;
  readonly holds?: readonly string[];
}

/**
 * The snapshot service over the disk service of `DiskHarness` (fake host, in-memory database, fake helper client), with
 * its after-run hook captured so a test can call it as a run would. Fake timers drive it.
 */
export class SnapshotHarness {
  readonly h = new DiskHarness();
  /** Calls of the helper made by the snapshot service, in the order they started and ended: `start op`, `end op`. */
  readonly trace: string[] = [];
  #service: SnapshotService | undefined;
  #hook: AfterRunHook | undefined;

  get snapshots(): SnapshotService {
    this.#service ??= createSnapshotService({
      database: this.h.database,
      helper: this.#traced(this.h.client),
      disks: this.h.disks,
      audit: { record: (entry) => void this.h.audit.push(entry) },
      clock: () => new Date(),
      runs: {
        registerAfterRun: (_name, hook) => {
          this.#hook = hook;
        },
      },
    });
    return this.#service;
  }

  /** An awake disk with the dataset `data` besides the pool root. */
  async awakeDisk(seed: KnownDiskSeed = {}): Promise<KnownDisk> {
    const disk = this.h.add({ imported: true, datasets: [{ name: "data" }], ...seed });
    await this.h.disks.ready;
    return disk;
  }

  /** The same-named snapshot on the pool root and on `data`, as an old recursive snapshot of the pool left them. */
  seed(pool: string, ...seeds: SnapshotSeed[]): void {
    this.seedOn([pool, `${pool}/data`], ...seeds);
  }

  /** Each snapshot on each of these datasets, by full name. */
  seedOn(datasets: readonly string[], ...seeds: SnapshotSeed[]): void {
    for (const seed of seeds) {
      for (const dataset of datasets) {
        this.h.zfsHost.addSnapshot({
          dataset,
          name: seed.name,
          createdAtEpochSeconds: Date.parse(seed.createdAt) / 1000,
          usedBytes: seed.usedBytes ?? 0,
          label: seed.label ?? null,
          holds: seed.holds ?? [],
        });
      }
    }
  }

  async names(pool: string): Promise<string[]> {
    return [...new Set((await this.h.zfsHost.zfs.listSnapshots(pool)).map((snapshot) => snapshot.name))];
  }

  /** The names of one dataset's own snapshots, oldest first. */
  async namesOn(dataset: string): Promise<string[]> {
    const pool = dataset.split("/")[0] ?? dataset;
    return (await this.h.zfsHost.zfs.listSnapshots(pool))
      .filter((snapshot) => snapshot.dataset === dataset)
      .map((snapshot) => snapshot.name);
  }

  /** Each `destroySnapshots` call's arguments, in order. */
  destroyCalls(): { targets: { dataset: string; name: string }[]; dryRun: boolean }[] {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return this.h.client.callsTo("zfs.destroySnapshots").map((call) => JSON.parse(call.slice(call.indexOf(" ") + 1)) as never);
  }

  /** Runs the after-run hook as a run on the disk's Pool would, of a job whose destination is `data/photos` unless given. */
  async runHook(
    disk: KnownDisk,
    options: { readonly signal?: AbortSignal; readonly destination?: string } = {},
  ): Promise<{ outcome: AfterRunOutcome | void; log: string[] }> {
    void this.snapshots;
    if (this.#hook === undefined) throw new Error("The hook is not registered.");
    const log: string[] = [];
    const context: Pick<AfterRunContext, "pool" | "signal" | "step" | "log"> & {
      readonly run: { readonly settings: { readonly destinationPath: string } };
    } = {
      run: { settings: { destinationPath: options.destination ?? "data/photos" } },
      pool: { poolId: disk.poolId, poolName: disk.poolName, poolGuid: disk.guid },
      signal: options.signal ?? new AbortController().signal,
      step: (name) => void log.push(`step ${name}`),
      log: (kind, text) => void log.push(`${kind} ${text}`),
    };
    // The hook reads only these; the rest of the run and the job are the run engine's business.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const outcome = await this.#hook(context as AfterRunContext);
    return { outcome, log };
  }

  close(): void {
    this.h.disks.close();
  }

  #traced(client: HelperClient): HelperClient {
    const trace = this.trace;
    return {
      ...client,
      async call(operation, args, options) {
        trace.push(`start ${operation}`);
        try {
          return await client.call(operation, args, options);
        } finally {
          trace.push(`end ${operation}`);
        }
      },
    };
  }
}
