import type {
  DiskAddition,
  DiskDetail,
  DiskState,
  DiskSummary,
  UpdateDiskBody,
  UsbDiskListing,
  WakeStep,
  SleepStep,
} from "@notlost/contracts";
import type { Database, DiskRow } from "@notlost/core";
import {
  clearProblem,
  getDisk,
  getHealth,
  listDisks,
  recordHealth,
  recordSpace,
  recordWake,
  setDiskPort,
  setProblem,
  updateDiskSettings,
} from "@notlost/core";
import type { Clock } from "../../clock.ts";
import type { HelperClient } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import { Additions } from "./addition.ts";
import { deriveState, findInSnapshot, toDetail, toSummary } from "./disk-state.ts";
import { isPersistedProblem, toDiskError } from "./errors.ts";
import { performHealthRead } from "./health-read.ts";
import { checkLabel } from "./labels.ts";
import { LeaseBook } from "./leases.ts";
import { busyRetrier, OperationQueue } from "./operation-queue.ts";
import type { OperationEnv } from "./operations.ts";
import { PresenceTracker, type ImportedPool } from "./presence.ts";
import { isAddedDisk } from "./recognition.ts";
import { performSleep } from "./sleep.ts";
import { defaultDiskTimings, delay, type DiskTimings } from "./timings.ts";
import {
  DiskError,
  type AdditionRequest,
  type AwakeDisk,
  type BrowseEndReason,
  type DiskDevices,
  type DiskLeases,
  type EnsuredDisk,
  type LeaseId,
} from "./types.ts";
import { performWake } from "./wake.ts";
import type { DiskProgress } from "@notlost/contracts";

export interface DiskDevicesOptions {
  readonly database: Database;
  readonly helper: HelperClient;
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: Clock;
  readonly timings?: Partial<DiskTimings>;
}

type StateListener = (state: DiskState) => void;

const LOCKED_MESSAGE = "An encrypted dataset is locked. NotLost cannot unlock it yet, so that data stays out of reach.";

/** The disk devices service of devices 0001 to 0004. It starts its presence poll when created. */
export function createDiskDevices(options: DiskDevicesOptions): DiskDevices {
  return new DiskService(options);
}

class DiskService implements DiskDevices {
  readonly ready: Promise<void>;
  readonly leases: DiskLeases;
  readonly #database: Database;
  readonly #helper: HelperClient;
  readonly #audit: Pick<AuditLog, "record">;
  readonly #clock: Clock;
  readonly #timings: DiskTimings;
  readonly #queue = new OperationQueue();
  readonly #presence: PresenceTracker;
  readonly #leaseBook: LeaseBook;
  readonly #additions: Additions;
  readonly #env: OperationEnv;
  readonly #progress = new Map<string, DiskProgress>();
  readonly #wakes = new Map<string, Promise<AwakeDisk>>();
  readonly #lastEmitted = new Map<string, string>();
  readonly #listeners = new Set<StateListener>();
  /** The disks whose health read is queued or running, so a refresh never queues a second one. */
  readonly #healthReads = new Set<string>();
  #rebuilt = false;
  #closed = false;

  constructor(options: DiskDevicesOptions) {
    this.#database = options.database;
    this.#helper = options.helper;
    this.#audit = options.audit;
    this.#clock = options.clock;
    this.#timings = { ...defaultDiskTimings, ...options.timings };
    this.#env = {
      helper: this.#helper,
      clock: this.#clock,
      timings: this.#timings,
      delay,
      mutate: busyRetrier(this.#clock, this.#timings),
    };
    this.#leaseBook = new LeaseBook(this.#clock, {
      onChange: (diskId) => {
        this.#emit(diskId);
      },
      onEmpty: (diskId) => {
        this.#sleepWhenIdle(diskId);
      },
    });
    this.leases = this.#leaseApi();
    this.#additions = new Additions({
      ...this.#env,
      db: this.#database.db,
      queue: this.#queue,
      onDiskAdded: (diskId) => {
        this.#emit(diskId);
        void this.#presence.refresh();
      },
    });
    this.#presence = new PresenceTracker(this.#helper, this.#timings.presenceIntervalMs, () => {
      this.#onPass();
    });
    this.ready = this.#presence.start();
  }

  list(): DiskSummary[] {
    return listDisks(this.#database.db).map((disk) => toSummary(this.#detail(disk)));
  }

  get(diskId: string): DiskDetail | null {
    const disk = getDisk(this.#database.db, diskId);
    return disk === undefined ? null : this.#detail(disk);
  }

  state(diskId: string): DiskState {
    return this.#detail(this.#require(diskId)).state;
  }

  onStateChange(listener: StateListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async ensureAwake(diskId: string, options: { readonly signal?: AbortSignal } = {}): Promise<EnsuredDisk> {
    const disk = this.#require(diskId);
    const state = this.state(diskId);
    const usable = state.power === "awake" && state.poolImported && this.#presence.helperAvailable && state.progress === null;
    const awake = usable ? awakeOf(disk) : await untilAborted(this.#startWake(diskId, false), options.signal);
    this.#leaseBook.touchHand(diskId);
    return { diskId, ...awake };
  }

  requireAwake(diskId: string): AwakeDisk {
    const disk = this.#require(diskId);
    const state = this.state(diskId);
    if (state.power === "not-found") throw new DiskError("not-found", "The disk is not plugged in.");
    if (state.power !== "awake" || !state.poolImported) throw new DiskError("asleep", "The disk is asleep.");
    return awakeOf(disk);
  }

  endBrowsing(diskId: string): void {
    this.#leaseBook.endKinds(diskId, ["browse"], "sleep");
  }

  async wake(diskId: string): Promise<void> {
    this.#require(diskId);
    this.#leaseBook.holdByHand(diskId, this.#timings.leaseMs);
    // A failed wake is on the disk's state.
    await this.#startWake(diskId, false).catch(() => undefined);
  }

  async sleep(diskId: string, options: { readonly endBrowsing?: boolean } = {}): Promise<void> {
    this.#require(diskId);
    const endBrowsing = options.endBrowsing === true;
    this.#checkManualSleep(diskId, endBrowsing);
    this.#leaseBook.endKinds(diskId, ["browse", "hand", "restart"], "sleep", { quiet: true });
    await this.#queue.run(diskKey(diskId), async () => {
      // A run or a browse may have come in while this sleep waited its turn. A wake by hand since then is queued
      // behind this sleep and keeps its lease.
      this.#checkManualSleep(diskId, endBrowsing);
      this.#leaseBook.endKinds(diskId, ["browse"], "sleep", { quiet: true });
      await this.#sleepNow(diskId);
    });
  }

  async importAnyway(diskId: string, options: { readonly confirmed: boolean }): Promise<void> {
    const disk = this.#require(diskId);
    if (!options.confirmed || disk.problemCode !== "pool-in-use-elsewhere") {
      throw new DiskError("not-applicable", "Import anyway only applies to a disk whose pool is in use elsewhere.");
    }
    this.#leaseBook.holdByHand(diskId, this.#timings.leaseMs);
    const subject = `pool ${disk.poolName ?? "?"} (GUID ${disk.poolGuid ?? "?"})`;
    try {
      await this.#startWake(diskId, true);
      this.#audit.record({
        action: "pool-import-anyway",
        disk: { id: disk.id, name: disk.label },
        result: "succeeded",
        detail: `Imported ${subject} with force.`,
      });
    } catch (error) {
      const failure = toDiskError(error);
      this.#audit.record({
        action: "pool-import-anyway",
        disk: { id: disk.id, name: disk.label },
        result: "failed",
        detail: `Importing ${subject} with force failed: ${failure.message}`,
      });
    }
  }

  async confirmPort(diskId: string, busId: string): Promise<void> {
    this.#require(diskId);
    if (!this.state(diskId).candidates.some((candidate) => candidate.busId === busId)) {
      throw new DiskError("not-applicable", "This USB disk is not one of the candidates.");
    }
    setDiskPort(this.#database.db, diskId, busId, this.#clock().toISOString());
    await this.#presence.refresh();
    this.#emit(diskId);
  }

  updateSettings(diskId: string, changes: UpdateDiskBody): DiskDetail {
    const disk = this.#require(diskId);
    const label = changes.label === undefined ? undefined : checkLabel(this.#database.db, changes.label, diskId);
    const updated = updateDiskSettings(
      this.#database.db,
      diskId,
      {
        ...(label === undefined ? {} : { label }),
        ...(changes.sleepWhenIdle === undefined ? {} : { sleepWhenIdle: changes.sleepWhenIdle }),
        ...(changes.spinDownOnSleep === undefined ? {} : { spinDownOnSleep: changes.spinDownOnSleep }),
      },
      this.#clock().toISOString(),
    );
    this.#emit(diskId);
    return this.#detail(updated ?? disk);
  }

  async listUsbDisks(): Promise<UsbDiskListing[]> {
    const { devices } = await this.#helper.call("usb.list", {}).catch((error: unknown) => {
      throw toDiskError(error);
    });
    const disks = listDisks(this.#database.db);
    return devices.map((device) => ({
      busId: device.busId,
      vendor: device.vendor,
      product: device.product,
      serial: device.serial,
      model: device.model,
      sizeBytes: device.sizeBytes,
      bound: device.bound,
      addedAs: disks.find((disk) => isAddedDisk(disk, device))?.label ?? null,
    }));
  }

  startAddition(request: AdditionRequest): Promise<string> {
    return this.#additions.start(request);
  }

  getAddition(additionId: string): DiskAddition | null {
    return this.#additions.get(additionId);
  }

  onAdditionChange(listener: (addition: DiskAddition) => void): () => void {
    return this.#additions.onChange(listener);
  }

  close(): void {
    this.#closed = true;
    this.#presence.stop();
    this.#leaseBook.close();
  }

  #leaseApi(): DiskLeases {
    return {
      acquireRun: (diskId, { runId, keepAwake }) => {
        this.#require(diskId);
        return this.#leaseBook.acquire(diskId, { kind: "run", holderId: runId, keepAwake });
      },
      acquireBrowse: (diskId, { sessionId, onEnd }: { sessionId: string; onEnd: (reason: BrowseEndReason) => void }): LeaseId => {
        this.#require(diskId);
        return this.#leaseBook.acquire(diskId, { kind: "browse", holderId: sessionId, timeToLiveMs: this.#timings.leaseMs, onEnd });
      },
      touch: (leaseId) => {
        this.#leaseBook.touch(leaseId);
      },
      release: (leaseId) => {
        this.#leaseBook.release(leaseId);
      },
      touchHand: (diskId) => {
        this.#leaseBook.touchHand(diskId);
      },
    };
  }

  #require(diskId: string): DiskRow {
    const disk = getDisk(this.#database.db, diskId);
    if (disk === undefined) throw new DiskError("unknown-disk", "There is no such disk.");
    return disk;
  }

  #detail(disk: DiskRow): DiskDetail {
    const state = deriveState(
      {
        disk,
        snapshot: this.#presence.snapshot,
        helperAvailable: this.#presence.helperAvailable,
        progress: this.#progress.get(disk.id) ?? null,
        leases: this.#leaseBook,
        health: getHealth(this.#database.db, disk.id),
      },
      this.#clock(),
    );
    return toDetail(disk, state);
  }

  /** Tells the listeners when the disk's state or settings differ from what they were last told. */
  #emit(diskId: string): void {
    if (this.#closed) return;
    const disk = getDisk(this.#database.db, diskId);
    if (disk === undefined) return;
    const detail = this.#detail(disk);
    // The problem's time of a derived problem moves with the clock; it is not a change.
    const key = JSON.stringify({
      ...detail,
      state: { ...detail.state, problem: detail.state.problem && { ...detail.state.problem, at: "" } },
    });
    if (this.#lastEmitted.get(diskId) === key) return;
    this.#lastEmitted.set(diskId, key);
    for (const listener of this.#listeners) listener(detail.state);
  }

  #onPass(): void {
    if (this.#closed) return;
    const { snapshot, helperAvailable } = this.#presence;
    const disks = listDisks(this.#database.db);
    if (snapshot !== null && helperAvailable) {
      for (const disk of disks) this.#learnFrom(disk);
      if (!this.#rebuilt) this.#rebuildLeases(disks);
    }
    for (const disk of disks) this.#emit(disk.id);
  }

  /** What a good pass tells about a disk that is worth saving. */
  #learnFrom(disk: DiskRow): void {
    const { snapshot } = this.#presence;
    if (disk.problemCode === "not-found" && findInSnapshot(disk, snapshot).kind !== "notFound") clearProblem(this.#database.db, disk.id);
    const pool = snapshot?.imported.find((candidate) => candidate.guid === disk.poolGuid);
    if (pool !== undefined) {
      this.#saveSpace(disk, pool);
      this.#refreshHealth(disk.id);
    }
  }

  /** While a disk stays awake, its health is read again once the last read is `healthRefreshMs` old. */
  #refreshHealth(diskId: string): void {
    // A wake or a sleep in progress: the wake reads the health itself when it is done.
    if (this.#progress.has(diskId)) return;
    const health = getHealth(this.#database.db, diskId);
    const stale = health === null || this.#clock().getTime() - Date.parse(health.readAt) >= this.#timings.healthRefreshMs;
    if (stale) this.#readHealth(diskId);
  }

  /**
   * Queues a SMART read on the disk's operation queue, behind whatever runs now, so it never races a wake or a sleep;
   * it reads only a disk that is awake with its pool imported. Nothing waits on it and it never fails: a read that
   * gives no report is saved as `unknown`. A second read while one is queued or running is not queued.
   */
  #readHealth(diskId: string): void {
    if (this.#closed || this.#healthReads.has(diskId)) return;
    this.#healthReads.add(diskId);
    void this.#queue
      .run(diskKey(diskId), async () => {
        const disk = getDisk(this.#database.db, diskId);
        if (disk === undefined || this.#closed) return;
        const health = await performHealthRead(this.#env, disk);
        if (health === null || this.#closed || getDisk(this.#database.db, diskId) === undefined) return;
        recordHealth(this.#database.db, diskId, health);
        this.#emit(diskId);
      })
      .catch(() => undefined)
      .finally(() => {
        this.#healthReads.delete(diskId);
      });
  }

  #saveSpace(disk: DiskRow, pool: ImportedPool): void {
    const now = this.#clock();
    const stale = disk.spaceAt === null || now.getTime() - Date.parse(disk.spaceAt) >= this.#timings.spaceRefreshMs;
    const changed = disk.poolSizeBytes !== pool.sizeBytes || disk.poolAllocatedBytes !== pool.allocatedBytes;
    if (stale || changed)
      recordSpace(this.#database.db, disk.id, { sizeBytes: pool.sizeBytes, allocatedBytes: pool.allocatedBytes, at: now.toISOString() });
  }

  /** A disk found awake after a restart is kept awake for a while: nobody is known to hold it (devices 0004). */
  #rebuildLeases(disks: readonly DiskRow[]): void {
    this.#rebuilt = true;
    for (const disk of disks) {
      const state = this.#detail(disk).state;
      if (state.power === "awake" && state.poolImported) {
        this.#leaseBook.acquire(disk.id, { kind: "restart", holderId: "restart", timeToLiveMs: this.#timings.leaseMs });
      }
    }
  }

  #startWake(diskId: string, force: boolean): Promise<AwakeDisk> {
    const running = this.#wakes.get(diskId);
    if (running !== undefined && !force) return running;
    const wake = this.#queue.run(diskKey(diskId), () => this.#wakeNow(diskId, force));
    if (running === undefined) {
      this.#wakes.set(diskId, wake);
      const forget = (): void => {
        if (this.#wakes.get(diskId) === wake) this.#wakes.delete(diskId);
      };
      wake.then(forget, forget);
    }
    return wake;
  }

  async #wakeNow(diskId: string, force: boolean): Promise<AwakeDisk> {
    const disk = this.#require(diskId);
    const startedAt = this.#clock();
    const step = (wakeStep: WakeStep): void => {
      // The disk is being brought up from sleep: runs that ended before it do not count any more.
      if (wakeStep !== "finding" && wakeStep !== "mounting") this.#leaseBook.startCycle(diskId);
      this.#setProgress(diskId, { kind: "waking", step: wakeStep, startedAt: startedAt.toISOString(), limitMs: this.#timings.wakeLimitMs });
    };
    try {
      const result = await performWake({ ...this.#env, step }, disk, { force });
      const at = this.#clock().toISOString();
      const { db } = this.#database;
      recordWake(db, diskId, { at, usbPort: result.busId, poolName: result.poolName });
      recordSpace(db, diskId, { sizeBytes: result.pool.sizeBytes, allocatedBytes: result.pool.allocatedBytes, at });
      if (result.locked) setProblem(db, diskId, { code: "locked", message: LOCKED_MESSAGE, at });
      else clearProblem(db, diskId);
      // Queued behind this wake: the wake reports awake first and never waits on the read.
      this.#readHealth(diskId);
      return { poolName: result.poolName, poolGuid: result.poolGuid, locked: result.locked };
    } catch (error) {
      const failure = toDiskError(error);
      if (isPersistedProblem(failure.code)) {
        setProblem(this.#database.db, diskId, { code: failure.code, message: failure.message, at: this.#clock().toISOString() });
      }
      throw failure;
    } finally {
      await this.#finishOperation(diskId);
    }
  }

  /** The disk goes to sleep if it is awake and nobody holds it; the manual checks are done by the caller. */
  async #sleepNow(diskId: string): Promise<void> {
    const disk = this.#require(diskId);
    const step = (sleepStep: SleepStep): void => {
      this.#setProgress(diskId, { kind: "going-to-sleep", step: sleepStep });
    };
    try {
      const { spinDownFailure } = await performSleep({ ...this.#env, step }, disk);
      if (spinDownFailure === null) clearProblem(this.#database.db, diskId);
      else {
        const message = `The disk is asleep but may still be spinning: ${spinDownFailure}`;
        setProblem(this.#database.db, diskId, { code: "may-be-spinning", message, at: this.#clock().toISOString() });
      }
    } catch (error) {
      const failure = toDiskError(error);
      if (isPersistedProblem(failure.code)) {
        setProblem(this.#database.db, diskId, { code: failure.code, message: failure.message, at: this.#clock().toISOString() });
      }
    } finally {
      await this.#finishOperation(diskId);
    }
  }

  /** Looks at the host again while the progress still shows, so the state never goes back to stale facts. */
  async #finishOperation(diskId: string): Promise<void> {
    await this.#presence.refresh();
    this.#progress.delete(diskId);
    this.#emit(diskId);
  }

  #setProgress(diskId: string, progress: DiskProgress): void {
    this.#progress.set(diskId, progress);
    this.#emit(diskId);
  }

  #checkManualSleep(diskId: string, endBrowsing: boolean): void {
    if (this.#leaseBook.has(diskId, "run")) throw new DiskError("run-active", "A run is using this disk.");
    if (!endBrowsing && this.#leaseBook.has(diskId, "browse")) throw new DiskError("browse-open", "Someone is browsing this disk.");
  }

  /** The last lease ended: sleep when the disk's setting says so and no run asked to keep it awake. */
  #sleepWhenIdle(diskId: string): void {
    if (this.#closed) return;
    const disk = getDisk(this.#database.db, diskId);
    if (disk === undefined || !disk.sleepWhenIdle || this.#leaseBook.keptAwake(diskId)) return;
    void this.#queue
      .run(diskKey(diskId), async () => {
        // Re-checked at its turn: a run may have queued up behind the wake or the sleep before this one.
        if (this.#leaseBook.count(diskId) > 0) return;
        await this.#presence.refresh();
        const state = this.state(diskId);
        // A disk that is bound without its pool imported is not NotLost's to unbind.
        if (state.power === "awake" && state.poolImported) await this.#sleepNow(diskId);
      })
      .catch(() => undefined);
  }
}

const diskKey = (diskId: string): string => `disk:${diskId}`;

function awakeOf(disk: DiskRow): AwakeDisk {
  return { poolName: disk.poolName ?? "", poolGuid: disk.poolGuid ?? "", locked: disk.problemCode === "locked" };
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise;
  return new Promise<T>((resolve, reject) => {
    const cancel = (): void => {
      reject(new DiskError("cancelled", "The wait was cancelled."));
    };
    if (signal.aborted) return cancel();
    signal.addEventListener("abort", cancel, { once: true });
    promise.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", cancel);
    });
  });
}
