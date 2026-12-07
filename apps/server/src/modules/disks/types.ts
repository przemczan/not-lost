import type { DiskAddition, DiskDetail, DiskProblemCode, DiskState, DiskSummary, UpdateDiskBody, UsbDiskListing } from "@notlost/contracts";

export type LeaseId = string;

/** Why a browse lease ended, as its holder is told. */
export type BrowseEndReason = "ended" | "timeout" | "sleep";

/** Why a disk call failed. Besides the problems a disk shows, the others are refusals of a request. */
export type DiskErrorCode =
  | DiskProblemCode
  | "asleep"
  | "unknown-disk"
  | "run-active"
  | "browse-open"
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

export interface AwakeDisk {
  readonly poolName: string;
  readonly poolGuid: string;
  /** An encrypted dataset is locked (browse 0005). v1 doesn't unlock. */
  readonly locked: boolean;
}

export interface EnsuredDisk extends AwakeDisk {
  readonly diskId: string;
}

export interface DiskLeases {
  /** Held while a run is queued or running; released by its holder. */
  acquireRun(diskId: string, options: { readonly runId: string; readonly keepAwake: boolean }): LeaseId;
  /** Ends 10 minutes after its last `touch`. `onEnd` is called once. */
  acquireBrowse(diskId: string, options: { readonly sessionId: string; readonly onEnd: (reason: BrowseEndReason) => void }): LeaseId;
  touch(leaseId: LeaseId): void;
  release(leaseId: LeaseId): void;
  /** An action on the disk, such as a snapshot's: extends its `hand` lease to 10 minutes from now if held; never takes one. */
  touchHand(diskId: string): void;
}

export interface AdditionRequest {
  readonly busId: string;
  readonly label: string;
  /** The pool the disk must have, as the nas-sync import knows it; another pool refuses the addition with `pool-mismatch`. */
  readonly expectedPoolName?: string;
}

/** What later Tasks (Sync, Snapshots, Browse, Overview) and the routes call. Devices 0004. */
export interface DiskDevices {
  /** Resolved after the first presence pass. */
  readonly ready: Promise<void>;
  list(): DiskSummary[];
  get(diskId: string): DiskDetail | null;
  /** Throws `DiskError("unknown-disk")`. */
  state(diskId: string): DiskState;
  /** Called on every change of a disk's state or settings, and when a disk is added. Returns the unsubscribe. */
  onStateChange(listener: (state: DiskState) => void): () => void;

  /** Wakes the disk if it sleeps, and waits for it. Throws `DiskError(code, message)`. */
  ensureAwake(diskId: string, options?: { readonly signal?: AbortSignal }): Promise<EnsuredDisk>;
  /** Never wakes. Throws `DiskError("asleep")` and the problem codes when not usable. */
  requireAwake(diskId: string): AwakeDisk;
  readonly leases: DiskLeases;
  /** Ends every browse lease of the disk with `onEnd("sleep")`. */
  endBrowsing(diskId: string): void;

  /** Manual wake: takes or touches the `hand` lease, then wakes. Resolves when the wake ended; failures are in the state. */
  wake(diskId: string): Promise<void>;
  /** Manual sleep. Throws `DiskError("run-active" | "browse-open")` before queuing; resolves when the sleep ended. */
  sleep(diskId: string, options?: { readonly endBrowsing?: boolean }): Promise<void>;
  /** Only with the problem `pool-in-use-elsewhere`; writes the `pool-import-anyway` audit entry. */
  importAnyway(diskId: string, options: { readonly confirmed: boolean }): Promise<void>;
  /** Saves `usbPort` of the candidate the user picked, while the problem is `which-disk`. */
  confirmPort(diskId: string, busId: string): Promise<void>;
  /** Throws `DiskError("label-missing" | "label-in-use" | "unknown-disk")`. */
  updateSettings(diskId: string, changes: UpdateDiskBody): DiskDetail;

  listUsbDisks(): Promise<UsbDiskListing[]>;
  /** Throws `DiskError("label-missing" | "label-in-use" | "already-added" | "not-listed")`. */
  startAddition(request: AdditionRequest): Promise<string>;
  getAddition(additionId: string): DiskAddition | null;
  onAdditionChange(listener: (addition: DiskAddition) => void): () => void;

  /** Stops the presence poll and the timers. */
  close(): void;
}
