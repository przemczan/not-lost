import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunDetail } from "@notlost/contracts";
import {
  addDisk,
  encryptSecret,
  getSyncJob,
  getSyncRun,
  insertSyncJob,
  insertSyncRun,
  openDatabase,
  type Database,
  type NewSyncRun,
  type SyncRunRow,
} from "@notlost/core";
import { relocateMountpoints, startTestHelper, type TestHelper } from "@notlost/helper/testing";
import type { RsyncEvent, RsyncResult, RsyncRun } from "@notlost/host";
import type { Clock } from "../../../clock.ts";
import { createHelperClient, type HelperClient } from "../../../helper/index.ts";
import type { AuditRecord } from "../../audit/audit-log.ts";
import { DiskError, type AwakePool, type LeaseId } from "../../disks/index.ts";
import { NoticeRegistry } from "../../notices/notice-registry.ts";
import type { RunDisks, RunLogger, Timers } from "./env.ts";
import { createRunService, type RunEngine } from "./run-service.ts";

interface FakePool {
  readonly poolName: string;
  readonly poolGuid: string;
  locked: boolean;
}

/** The disk devices a run sees: Pools that are awake, or fail or wait to wake, and a record of the run leases. */
export class FakeRunDisks implements RunDisks {
  readonly ready: Promise<void> = Promise.resolve();
  /** `acquire <runId>` and `release <runId>`, in order. */
  readonly leaseLog: string[] = [];
  /** The Pool of each run lease taken, by run id. */
  readonly leasedPools = new Map<string, string>();
  readonly #held = new Map<LeaseId, string>();
  readonly #pools = new Map<string, FakePool>();
  readonly #wakeFailures = new Map<string, DiskError>();
  readonly #wakeGates = new Map<string, Promise<void>>();
  #leaseCount = 0;

  readonly leases: RunDisks["leases"] = {
    acquireRun: (poolId, { runId }) => {
      const leaseId = `lease-${++this.#leaseCount}`;
      this.#held.set(leaseId, runId);
      this.leasedPools.set(runId, poolId);
      this.leaseLog.push(`acquire ${runId}`);
      return leaseId;
    },
    release: (leaseId) => {
      const runId = this.#held.get(leaseId);
      if (runId === undefined) return;
      this.#held.delete(leaseId);
      this.leaseLog.push(`release ${runId}`);
    },
  };

  add(poolId: string, pool: { readonly poolName: string; readonly poolGuid: string }): void {
    this.#pools.set(poolId, { ...pool, locked: false });
  }

  /** The runs holding a lease now. */
  heldRuns(): string[] {
    return [...this.#held.values()];
  }

  lock(poolId: string): void {
    const pool = this.#pools.get(poolId);
    if (pool !== undefined) pool.locked = true;
  }

  failWake(poolId: string, error: DiskError): void {
    this.#wakeFailures.set(poolId, error);
  }

  /** Wakes of the Pool wait until the returned function is called. */
  holdWake(poolId: string): () => void {
    const gate = Promise.withResolvers<void>();
    this.#wakeGates.set(poolId, gate.promise);
    return () => {
      this.#wakeGates.delete(poolId);
      gate.resolve();
    };
  }

  async ensurePoolAwake(poolId: string, options: { readonly signal?: AbortSignal } = {}): Promise<AwakePool> {
    const gate = this.#wakeGates.get(poolId);
    if (gate !== undefined) await untilAborted(gate, options.signal);
    const failure = this.#wakeFailures.get(poolId);
    if (failure !== undefined) throw failure;
    const pool = this.#pools.get(poolId);
    if (pool === undefined) throw new DiskError("unknown-pool", "No such pool.");
    return { poolId, poolName: pool.poolName, poolGuid: pool.poolGuid, locked: pool.locked };
  }
}

function untilAborted(promise: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      reject(new DiskError("cancelled", "The wait was cancelled."));
    };
    if (signal?.aborted === true) return abort();
    signal?.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject);
  });
}

/** A copy the test drives: events, then a result. */
export interface HeldCopy {
  emit(event: RsyncEvent): void;
  copied(...paths: string[]): void;
  finish(result?: Partial<RsyncResult>): void;
  fail(error: unknown): void;
  readonly cancelCalls: number;
}

function heldCopy(): { readonly run: RsyncRun; readonly control: HeldCopy } {
  const pending: RsyncEvent[] = [];
  let wake: (() => void) | null = null;
  let closed = false;
  let cancelCalls = 0;
  let settle!: { resolve(result: RsyncResult): void; reject(error: unknown): void };
  const result = new Promise<RsyncResult>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const notify = (): void => {
    wake?.();
    wake = null;
  };
  const finish = (partial: Partial<RsyncResult> = {}): void => {
    closed = true;
    notify();
    settle.resolve({ exitCode: 0, cancelled: false, stats: { filesTransferred: 0, bytesTransferred: 0, filesDeleted: 0 }, ...partial });
  };
  const control: HeldCopy = {
    emit(event) {
      pending.push(event);
      notify();
    },
    copied(...paths) {
      for (const text of paths) pending.push({ type: "log", kind: "copied", text });
      notify();
    },
    finish,
    fail(error) {
      closed = true;
      notify();
      settle.reject(error);
    },
    get cancelCalls() {
      return cancelCalls;
    },
  };
  const run: RsyncRun = {
    events: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          const next = pending.shift();
          if (next !== undefined) yield next;
          else if (closed) return;
          else await new Promise<void>((resolve) => (wake = resolve));
        }
      },
    },
    cancel() {
      cancelCalls += 1;
      finish({ exitCode: null, cancelled: true });
    },
    result,
  };
  return { run, control };
}

export interface JobSeed {
  readonly name?: string;
  /** Default `pool-d1`, the Pool of `addDisk()`. */
  readonly poolId?: string;
  readonly sourceSubpath?: string;
  readonly destinationPath?: string;
  readonly mirror?: boolean;
  readonly automaticSnapshots?: boolean;
  readonly excludes?: readonly string[];
}

const SHARE = { address: "//nas/photos", username: "me", password: "secret" } as const;

/**
 * A run service against the real helper daemon on a temp socket with fake host ports, sharing its SQLite file, and
 * fake disk devices. Each mount gets a non-empty share unless `emptyShare` is set.
 */
export class RunHarness {
  readonly helper: TestHelper;
  readonly database: Database;
  readonly client: HelperClient;
  readonly disks = new FakeRunDisks();
  readonly audit: AuditRecord[] = [];
  readonly notices = new NoticeRegistry();
  readonly errors: unknown[] = [];
  /** Added to the real time. */
  offsetMs = 0;
  emptyShare = false;
  /** What the service is given in place of the helper client, set before it starts. */
  wrapHelper: (client: HelperClient) => HelperClient = (client) => client;
  /** The service's timers, set before it starts; the system's when unset. */
  timers: Timers | undefined;
  readonly clock: Clock = () => new Date(Date.now() + this.offsetMs);
  readonly #tmpDir: string;
  readonly #poolRoot: string;
  readonly #copies: HeldCopy[] = [];
  #shareTree: Record<string, number> = {};
  #runs: RunEngine | undefined;

  private constructor(tmpDir: string, helper: TestHelper) {
    this.#tmpDir = tmpDir;
    this.helper = helper;
    this.#poolRoot = join(tmpDir, "pools");
    mkdirSync(this.#poolRoot);
    relocateMountpoints(helper.fakes, this.#poolRoot);
    this.database = openDatabase(helper.host.databasePath);
    this.client = createHelperClient({ socketPath: helper.socketPath, callTimeoutMs: 5000 });
    helper.fakes.smb.addShare({ unc: SHARE.address, username: SHARE.username, password: SHARE.password });
    const mount = helper.fakes.smb.mount.bind(helper.fakes.smb);
    helper.fakes.smb.mount = async (request) => {
      await mount(request);
      if (!this.emptyShare) writeFileSync(join(request.mountPoint, "keep.txt"), "kept");
      helper.fakes.rsync.setTree(request.mountPoint, this.#shareTree);
    };
  }

  static async start(): Promise<RunHarness> {
    const tmpDir = mkdtempSync(join(tmpdir(), "nl-"));
    return new RunHarness(tmpDir, await startTestHelper({ tmpDir }));
  }

  /** The service, created at first use so a test can seed rows for its start. */
  get runs(): RunEngine {
    this.#runs ??= this.#create();
    return this.#runs;
  }

  /** Closes the service, as a server that stops does; the next use starts a new one on the same database. */
  async stop(): Promise<void> {
    await this.#runs?.close();
    this.#runs = undefined;
  }

  async restart(): Promise<RunEngine> {
    await this.stop();
    return this.runs;
  }

  /** A Disk with one Single Pool, `pool-<diskId>`, imported; returns the Pool's id. */
  addDisk(diskId = "d1", poolName = "tank"): string {
    return this.addDiskWithPools(diskId, [poolName])[0] ?? "";
  }

  /** A Disk with a Single Pool per name, `pool-<diskId>` then `pool-<diskId>-2` and on, each imported; returns their ids. */
  addDiskWithPools(diskId: string, poolNames: readonly string[]): string[] {
    const pools = poolNames.map((name, index) => {
      const guid = this.helper.fakes.zfsHost.addPool({ name, imported: true });
      mkdirSync(join(this.#poolRoot, name));
      const id = index === 0 ? `pool-${diskId}` : `pool-${diskId}-${index + 1}`;
      this.disks.add(id, { poolName: name, poolGuid: guid });
      return { id, name, guid };
    });
    addDisk(
      this.database.db,
      {
        disk: {
          id: diskId,
          label: `Disk ${diskId}`,
          usbVendor: "0781",
          usbProduct: "5583",
          usbSerial: diskId,
          usbPort: "2-1",
          usbModel: null,
          sizeBytes: null,
        },
        pools: pools.map((pool) => ({
          pool: { ...pool, layout: "single" as const },
          members: [{ diskId, vdevGuid: null, partitionUuid: null, partitionNumber: null, wholeDisk: null }],
        })),
      },
      new Date().toISOString(),
    );
    return pools.map((pool) => pool.id);
  }

  /** A child dataset of an added pool, such as `backups`, mounted in a folder of its own below the pool's. */
  addDataset(poolName: string, name: string): void {
    this.helper.fakes.zfsHost.addDataset(poolName, { name });
    mkdirSync(join(this.#poolRoot, poolName, name), { recursive: true });
  }

  addJob(seed: JobSeed = {}): string {
    const id = randomUUID();
    const shareId = randomUUID();
    const now = new Date().toISOString();
    const name = seed.name ?? `Job ${id.slice(0, 8)}`;
    insertSyncJob(this.database.db, {
      share: {
        id: shareId,
        address: SHARE.address,
        username: SHARE.username,
        encryptedPassword: encryptSecret(this.helper.host.key, SHARE.password, { id: shareId, ...SHARE }),
        createdAt: now,
        updatedAt: now,
      },
      job: {
        id,
        name,
        shareId,
        sourceSubpath: seed.sourceSubpath ?? "",
        poolId: seed.poolId ?? "pool-d1",
        destinationPath: seed.destinationPath ?? `backups/${id.slice(0, 8)}`,
        mirror: seed.mirror ?? false,
        automaticSnapshots: seed.automaticSnapshots ?? true,
        excludes: [...(seed.excludes ?? [])],
        createdAt: now,
        updatedAt: now,
      },
    });
    return id;
  }

  /** What the fake rsync finds in the share. */
  shareFiles(tree: Record<string, number>): void {
    this.#shareTree = { ...tree };
  }

  /** What the fake rsync finds at a destination of the disk's pool. */
  destinationFiles(poolName: string, destinationPath: string, tree: Record<string, number>): void {
    this.helper.fakes.rsync.setTree(join(this.#poolRoot, poolName, destinationPath), tree);
  }

  /** From now on each copy waits for the test; `copy(n)` drives the n-th one. */
  holdCopies(): void {
    this.helper.fakes.rsync.start = () => {
      const { run, control } = heldCopy();
      this.#copies.push(control);
      return run;
    };
  }

  /** The n-th held copy, once the helper started it. */
  async copy(index = 0): Promise<HeldCopy> {
    for (;;) {
      const copy = this.#copies[index];
      if (copy !== undefined) return copy;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  /** A row as a server that stopped would have left it. */
  insertRun(jobId: string, run: Partial<NewSyncRun> & Pick<NewSyncRun, "status">): string {
    const job = getSyncJob(this.database.db, jobId);
    if (job === undefined) throw new Error(`No job ${jobId}.`);
    const id = run.id ?? randomUUID();
    insertSyncRun(this.database.db, {
      id,
      jobId,
      jobName: job.job.name,
      poolId: job.job.poolId,
      poolName: job.poolName,
      diskLabel: job.diskLabel,
      trigger: "manual",
      queuedAt: new Date().toISOString(),
      ...run,
    });
    return id;
  }

  row(runId: string): SyncRunRow {
    const row = getSyncRun(this.database.db, runId);
    if (row === undefined) throw new Error(`No run ${runId}.`);
    return row;
  }

  /** Resolves when the run ended, with its detail. */
  ended(runId: string): Promise<RunDetail> {
    const runs = this.runs;
    const current = runs.get(runId);
    if (current !== null && current.status !== "queued" && current.status !== "running") return Promise.resolve(current);
    return new Promise((resolve) => {
      const off = runs.onRunEnded(({ run }) => {
        if (run.id !== runId) return;
        off();
        resolve(run);
      });
    });
  }

  /** Resolves when the run reached the step. */
  reached(runId: string, step: string): Promise<void> {
    if (this.runs.get(runId)?.step === step) return Promise.resolve();
    return new Promise((resolve) => {
      const off = this.runs.onRunChange((run) => {
        if (run.id !== runId || run.step !== step) return;
        off();
        resolve();
      });
    });
  }

  async close(): Promise<void> {
    await this.#runs?.close();
    await this.helper.close();
    this.database.sqlite.close();
    rmSync(this.#tmpDir, { recursive: true, force: true });
  }

  #create(): RunEngine {
    const logger: RunLogger = {
      warn: () => undefined,
      error: (fields: unknown) => {
        this.errors.push(fields);
      },
    };
    return createRunService({
      database: this.database,
      helper: this.wrapHelper(this.client),
      ...(this.timers === undefined ? {} : { timers: this.timers }),
      disks: this.disks,
      audit: { record: (entry) => void this.audit.push(entry) },
      notices: this.notices,
      clock: this.clock,
      logger,
    });
  }
}
