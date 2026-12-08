import type {
  AddPreparedDiskBody,
  ConfirmationArgument,
  CreatePoolsBody,
  DestroyPreparedPoolBody,
  DestroyPoolResponse,
  DiskAddition,
  DiskPreparation,
  DiskDetail,
  DiskLayout,
  DiskProblemCode,
  DiskRemoveErrorCode,
  DiskState,
  DiskSummary,
  MirrorDiskChange,
  MirrorDiskErrorCode,
  MirrorDiskLostErrorCode,
  MirrorDiskQuery,
  PoolAddition,
  PoolAdditionErrorCode,
  PoolDestroyErrorCode,
  PoolDetail,
  PoolSpaceView,
  PoolScan,
  PoolStatusView,
  PoolSummary,
  RemoveDiskResponse,
  StartPoolAdditionBody,
  UpdateDiskBody,
  PreparationCandidate,
  UsbDiskListing,
  WipeDiskBody,
  WritePartitionsBody,
} from "@notlost/contracts";

export type LeaseId = string;

/** Why a browse lease ended, as its holder is told. */
export type BrowseEndReason = "ended" | "timeout" | "sleep";

/** Why a disk or pool call failed. Besides the problems a Disk or a Pool shows, the others are refusals of a request. */
export type DiskErrorCode =
  | DiskProblemCode
  | "asleep"
  /** The Pool is open read-only, so nothing may write to it (devices 0012). */
  | "read-only"
  | "unknown-disk"
  | "unknown-pool"
  | "unknown-addition"
  | "run-active"
  | "browse-open"
  | "scrub-running"
  | "resilvering"
  | "not-applicable"
  | "label-in-use"
  | "label-missing"
  | "already-added"
  | "not-listed"
  | "cancelled";

export class DiskError extends Error {
  override name = "DiskError";
  readonly code: DiskErrorCode;

  constructor(code: DiskErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** Why Destroy pool was refused or failed (devices 0011); the route answers each with its status. */
export class PoolDestroyError extends Error {
  override name = "PoolDestroyError";
  readonly code: PoolDestroyErrorCode;

  constructor(code: PoolDestroyErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** Why Remove disk was refused or failed (devices 0013); the route answers each with its status. */
export class DiskRemoveError extends Error {
  override name = "DiskRemoveError";
  readonly code: DiskRemoveErrorCode;

  constructor(code: DiskRemoveErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** Why Add a mirror disk or Replace was refused or failed (devices spec); the routes answer each with its status. */
export class MirrorDiskError extends Error {
  override name = "MirrorDiskError";
  readonly code: MirrorDiskErrorCode;

  constructor(code: MirrorDiskErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** Why Add a pool was refused or failed (platform 0017); the routes answer each with its status. */
export class PoolAdditionError extends Error {
  override name = "PoolAdditionError";
  readonly code: PoolAdditionErrorCode;

  constructor(code: PoolAdditionErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** Why "<pool>'s other disk is lost" was refused (devices 0007). */
export class MirrorDiskLostError extends Error {
  override name = "MirrorDiskLostError";
  readonly code: MirrorDiskLostErrorCode;

  constructor(code: MirrorDiskLostErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** A Pool that is imported and mounted, as a run, a snapshot or a browse uses it (devices 0007). */
export interface AwakePool {
  readonly poolId: string;
  readonly poolName: string;
  readonly poolGuid: string;
  /** An encrypted dataset is locked (browse 0005). v1 doesn't unlock. */
  readonly locked: boolean;
}

/** The leases that hold a Pool, and so keep each of its Disks awake (devices 0007). */
export interface PoolLeases {
  /** Held while a run is queued or running; released by its holder. */
  acquireRun(poolId: string, options: { readonly runId: string; readonly keepAwake: boolean }): LeaseId;
  /** Ends 10 minutes after its last `touch`. `onEnd` is called once. */
  acquireBrowse(poolId: string, options: { readonly sessionId: string; readonly onEnd: (reason: BrowseEndReason) => void }): LeaseId;
  touch(leaseId: LeaseId): void;
  release(leaseId: LeaseId): void;
  /** An action on the Pool, such as a snapshot's: extends its `hand` lease to 10 minutes from now if held; never takes one. */
  touchHand(poolId: string): void;
}

/** What a manual sleep or export may end on its way: browsing, and a scrub (never a resilver). */
export interface ManualSleepOptions {
  readonly endBrowsing?: boolean;
  readonly stopScrub?: boolean;
}

/** How a change to a Pool's datasets by hand uses the Pool (devices 0008, 0009). */
export interface DatasetChangeOptions {
  /**
   * What use of the Pool refuses it: nothing (a create, a read, a compression or quota change), a run copying into
   * the Pool (a read-only change), or a run and an open browse session too (rename, destroy, a mountpoint change).
   */
  readonly refusedBy: "nothing" | "runs" | "runs-and-browsing";
  /** Ends the Pool's browse sessions first instead of refusing with `browse-open`. */
  readonly endBrowsing?: boolean;
  /**
   * Only reads the Pool, so it runs while the Pool is open read-only; anything else is refused then with `read-only`
   * (devices 0012).
   */
  readonly readsOnly?: true;
}

export interface AdditionRequest {
  readonly busId: string;
  readonly label: string;
  /** A pool the disk must have, as the nas-sync import knows it; a disk without it refuses the addition with `pool-mismatch`. */
  readonly expectedPoolName?: string;
  /** Adds the Disk with every Pool found without waiting for the user's confirm, as the nas-sync import does. */
  readonly confirm?: boolean;
}

/**
 * What the other modules (Sync, Snapshots, Browse, Import, Overview) and the routes call (devices 0004, 0007). A Disk is
 * what powers up and down; a Pool is what is woken, used and leased.
 */
export interface DiskDevices {
  /** Resolved after the first presence pass. */
  readonly ready: Promise<void>;

  // Disks
  list(): DiskSummary[];
  get(diskId: string): DiskDetail | null;
  /**
   * The Disk's partitions and the Pool on each, read from the host only while it is awake; null for an unknown Disk. A
   * failed read is `unreadable`, its error handed to `onUnreadable`.
   */
  layout(diskId: string, options?: { readonly onUnreadable?: (error: unknown) => void }): Promise<DiskLayout | null>;
  /** Throws `DiskError("unknown-disk")`. */
  state(diskId: string): DiskState;
  /** Called on every change of a Disk's state, settings or Pools, and when a Disk is added. Returns the unsubscribe. */
  onStateChange(listener: (state: DiskState) => void): () => void;
  /** Called when a Disk is forgotten, as its last Pool was destroyed (devices 0011). Returns the unsubscribe. */
  onDiskRemoved(listener: (diskId: string) => void): () => void;

  // Pools
  listPools(): PoolSummary[];
  getPool(poolId: string): PoolDetail | null;
  /** The ids of the Disks the Pool sits on, by id. Throws `DiskError("unknown-pool")`. */
  poolDiskIds(poolId: string): string[];
  /** Whether one of the Pool's Disks is waking now. Throws `DiskError("unknown-pool")`. */
  isPoolWaking(poolId: string): boolean;
  /**
   * Wakes the Pool if it isn't imported, and waits for it. Throws `DiskError(code, message)`, `read-only` while it is
   * open read-only (devices 0012).
   */
  ensurePoolAwake(poolId: string, options?: { readonly signal?: AbortSignal }): Promise<AwakePool>;
  /** Never wakes. Throws `DiskError("asleep")`, `"not-found"` or `"unknown-pool"` when the Pool isn't usable now. */
  requirePoolAwake(poolId: string): AwakePool;
  /**
   * Throws `DiskError("read-only")` while the Pool is open read-only (devices 0012), so nothing may write to it, or
   * `"unknown-pool"`. It doesn't check that the Pool is imported.
   */
  requirePoolWritable(poolId: string): void;
  readonly leases: PoolLeases;
  /** Ends every browse lease of the Pool with `onEnd("sleep")`. */
  endBrowsing(poolId: string): void;

  /**
   * Manual wake of a Pool: takes or touches its `hand` lease, then wakes. Resolves when the wake ended; failures are in
   * the state. Throws `DiskError("read-only")` while it is open read-only.
   */
  wakePool(poolId: string): Promise<void>;
  /**
   * Manual sleep of a Pool: exports it, then sleeps each of its Disks no other leased Pool holds. Throws
   * `DiskError("run-active" | "browse-open" | "scrub-running" | "resilvering")` before queuing; resolves when the sleep
   * ended.
   */
  sleepPool(poolId: string, options?: ManualSleepOptions): Promise<void>;
  /**
   * Manual export of a Pool: exports only this Pool and leaves its Disks bound; each then sleeps only as its own setting
   * says. Throws as `sleepPool` does, or `DiskError("not-applicable")` when the Pool isn't imported.
   */
  exportPool(poolId: string, options?: ManualSleepOptions): Promise<void>;
  /**
   * The imported Pool's status, read again when the last read is a few seconds old; null while the Pool isn't imported,
   * which is never read. Throws `DiskError("unknown-pool")`.
   */
  poolStatus(poolId: string): Promise<PoolStatusView | null>;
  /** Starts or stops a scrub. Throws `DiskError("asleep" | "read-only" | "resilvering" | "unknown-pool")`. */
  scrubPool(poolId: string, action: "start" | "stop"): Promise<void>;
  /** Called when a status read shows a Pool's scrub or resilver ended. Returns the unsubscribe. */
  onScanEnded(listener: (poolId: string, scan: PoolScan) => void): () => void;
  /**
   * Runs a change to the Pool's datasets (devices 0008) on the Pool's operation queue, with the Pool imported; touches
   * its hand lease. Throws `DiskError("asleep" | "not-found" | "unknown-pool")`, `DiskError("read-only")` unless it
   * `readsOnly`, and `DiskError("run-active" | "browse-open")` as its `refusedBy` says, as a manual sleep does, except
   * that a queued run doesn't count.
   */
  changePoolDatasets<T>(poolId: string, options: DatasetChangeOptions, work: (pool: AwakePool) => Promise<T>): Promise<T>;
  /** Only with the Pool's problem `pool-in-use-elsewhere`; writes the `pool-import-anyway` audit entry. */
  importAnyway(poolId: string, options: { readonly confirmed: boolean }): Promise<void>;
  /**
   * Opens a Mirror's stale side alone read-only and holds it by hand (devices 0012). Throws `DiskError("not-applicable"
   * | "run-active" | "unknown-pool")` before any host command; once the helper was called, writes the
   * `pool-open-read-only` audit entry and resolves, a failure in the state.
   */
  openPoolReadOnly(poolId: string, options: { readonly confirmed: boolean }): Promise<void>;
  /**
   * Destroys an added, imported Pool with its typed confirmation (devices 0011) and forgets each of its Disks left with no
   * Pool. Throws `DiskError("unknown-pool")`, or `PoolDestroyError`: `asleep`, `read-only`, `has-jobs` and `run-active` before any
   * host command, `destroy-failed` once the host's command failed, after the failed audit entry.
   */
  destroyPool(poolId: string, confirmation: ConfirmationArgument): Promise<DestroyPoolResponse>;

  /**
   * Forgets a Disk without touching its data (devices 0013): its imported Pools are exported and it powers down, the
   * Pools only on it go and each Mirror with another added side stays, degraded. Throws `DiskRemoveError`: `not-found`,
   * a block before any host command, `export-failed` once an export failed, after the failed audit entry.
   */
  removeDisk(diskId: string): Promise<RemoveDiskResponse>;

  /** Manual wake of a Disk: wakes each of its Pools. */
  wake(diskId: string): Promise<void>;
  /** Manual sleep of a Disk: exports each of its Pools first. Refused as `sleepPool` is, for any of its Pools. */
  sleep(diskId: string, options?: ManualSleepOptions): Promise<void>;
  /** Saves `usbPort` of the candidate the user picked, while the problem is `which-disk`. */
  confirmPort(diskId: string, busId: string): Promise<void>;
  /** Throws `DiskError("label-missing" | "label-in-use" | "unknown-disk")`. */
  updateSettings(diskId: string, changes: UpdateDiskBody): DiskDetail;

  listUsbDisks(): Promise<UsbDiskListing[]>;
  /** Throws `DiskError("label-missing" | "label-in-use" | "already-added" | "not-listed")`. */
  startAddition(request: AdditionRequest): Promise<string>;
  getAddition(additionId: string): DiskAddition | null;
  /**
   * Adds the Disk with every Pool a `found` addition lists. Throws `DiskError("unknown-addition")`, or
   * `DiskError("not-applicable")` unless the addition is `found`; resolves once it is `added` or `refused`.
   */
  confirmAddition(additionId: string): Promise<void>;
  onAdditionChange(listener: (addition: DiskAddition) => void): () => void;

  /** Prepare a disk (devices 0006). */
  readonly preparations: DiskPreparations;
  /** Add a mirror disk and Replace a mirror disk (devices spec). */
  readonly mirrorDisks: MirrorDiskFlows;
  /** Add a pool to an added Disk (platform 0017). */
  readonly poolAdditions: PoolAdditionFlows;

  /** Stops the presence poll and the timers. */
  close(): void;
}

/** Why a step of Prepare a disk was refused or failed; the routes answer each with its status. */
export type PreparationErrorCode =
  | "not-found"
  | "already-added"
  | "not-listed"
  | "target-in-use"
  | "target-system"
  | "confirmation-required"
  | "confirmation-mismatch"
  | "confirmation-expired"
  | "confirmation-stale"
  | "not-prepared"
  | "invalid-partitions"
  | "duplicate-name"
  | "name-taken"
  | "not-created-here"
  | "busy"
  | "label-missing"
  | "label-in-use"
  | "wipe-failed"
  | "partitions-failed"
  | "destroy-failed"
  | "helper-unavailable";

export class PreparationError extends Error {
  override name = "PreparationError";
  readonly code: PreparationErrorCode;

  constructor(code: PreparationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/**
 * Prepare a disk (devices 0006, platform 0016): wipe a USB disk that isn't added, partition it, create its Pools and add
 * it. Each step runs on the disk's `usb:<busId>` queue and throws `PreparationError`; the view is read from the host
 * each time.
 */
export interface DiskPreparations {
  /** Every USB disk, an unbound one bound first so its layout can be read. */
  candidates(): Promise<PreparationCandidate[]>;
  get(busId: string): Promise<DiskPreparation>;
  wipe(busId: string, body: WipeDiskBody): Promise<DiskPreparation>;
  writePartitions(busId: string, body: WritePartitionsBody): Promise<DiskPreparation>;
  /** Back on Pools: Partitions again, while no pool is created and nothing was written (Whole disk). */
  backToPartitions(busId: string): Promise<DiskPreparation>;
  createPools(busId: string, body: CreatePoolsBody): Promise<DiskPreparation>;
  destroyPool(busId: string, body: DestroyPreparedPoolBody): Promise<DiskPreparation>;
  /** Starts Add disk; its progress is the preparation's `addition`. */
  add(busId: string, body: AddPreparedDiskBody): Promise<DiskPreparation>;
  /** Called on every change of a preparation. Returns the unsubscribe. */
  onChange(listener: (preparation: DiskPreparation) => void): () => void;
}

/**
 * Add a mirror disk and Replace a mirror disk (devices spec): Pick and Wipe as Prepare a disk has them, then Attach or
 * Replace, then Add disk through the new disk's preparation. Each throws `MirrorDiskError`.
 */
export interface MirrorDiskFlows {
  /** The flow as it stands, read from the host and the stored members each time. */
  get(poolId: string, query: MirrorDiskQuery): Promise<MirrorDiskChange>;
  /** Starts the flow, taking the Pool's `hand` lease until Add disk is done or the flow is left. */
  start(poolId: string, query: Pick<MirrorDiskQuery, "mode" | "member">): Promise<MirrorDiskChange>;
  /** Leaves the flow and gives the `hand` lease back. */
  leave(poolId: string): void;
  attach(poolId: string, busId: string): Promise<MirrorDiskChange>;
  replace(
    poolId: string,
    body: { readonly busId: string; readonly member: string; readonly confirmation: ConfirmationArgument },
  ): Promise<MirrorDiskChange>;
  /** "<pool>'s other disk is lost". Throws `MirrorDiskLostError`. */
  markLost(poolId: string, vdevGuid: string): void;
}

/**
 * Add a pool to an added Disk (platform 0017): the Disk's spaces, then one Add on the Disk's queue that exports its
 * Pools, makes the space, creates and stores the Pool, and imports the exported Pools again whatever happens. Each
 * throws `PoolAdditionError`.
 */
export interface PoolAdditionFlows {
  /** Wakes the Disk's power only and reads its spaces. */
  space(diskId: string): Promise<PoolSpaceView>;
  /** Checks the request on the Disk's queue, stores the addition and answers it at `exporting`; the Add goes on after. */
  start(diskId: string, body: StartPoolAdditionBody): Promise<PoolAddition>;
  get(additionId: string): PoolAddition | null;
}
