import type {
  ActionResult,
  CreateSnapshotBody,
  RemovalPreview,
  RetentionPolicy,
  RetentionPreview,
  SnapshotErrorCode,
  SnapshotList,
  SnapshotSummary,
} from "@notlost/contracts";
import type { DiskErrorCode } from "../disks/index.ts";

/** Why a snapshot call failed: one of the API's codes, or the disk's own refusal (such as `locked`). */
export type SnapshotServiceErrorCode = SnapshotErrorCode | DiskErrorCode;

export class SnapshotError extends Error {
  override name = "SnapshotError";
  readonly code: SnapshotServiceErrorCode;

  constructor(code: SnapshotServiceErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** The names of the disk's snapshots open in a Browse session. */
export type ViewedProvider = (diskId: string) => ReadonlySet<string>;

export interface RetentionService {
  /** Works while the disk is asleep. Throws `SnapshotError("not-found")`. */
  get(diskId: string): RetentionPolicy;
  /** `{ available: false }` while the disk is asleep; otherwise touches the hand lease. */
  preview(diskId: string, policy: RetentionPolicy): Promise<RetentionPreview>;
  /** Throws `confirmation-required` when a count goes down without `confirmLowering`. Destroys nothing. */
  save(diskId: string, policy: RetentionPolicy, options: { readonly confirmLowering?: boolean }): RetentionPolicy;
}

/**
 * Snapshots of a disk's pool (snapshots 0001–0004). Every manual action requires the disk awake and touches its
 * hand lease; every helper call of one disk runs one at a time. Throws `SnapshotError`.
 */
export interface SnapshotService {
  list(diskId: string): Promise<SnapshotList>;
  create(diskId: string, body: CreateSnapshotBody): Promise<SnapshotSummary>;
  previewRemoval(diskId: string, names: readonly string[]): Promise<RemovalPreview>;
  remove(diskId: string, names: readonly string[]): Promise<ActionResult[]>;
  protect(diskId: string, names: readonly string[]): Promise<ActionResult[]>;
  unprotect(diskId: string, names: readonly string[]): Promise<ActionResult[]>;
  readonly retention: RetentionService;
  /** Internal, for Browse; on no route. Returns the unregister. Without a provider nothing counts as viewed. */
  registerViewedProvider(provider: ViewedProvider): () => void;
}
