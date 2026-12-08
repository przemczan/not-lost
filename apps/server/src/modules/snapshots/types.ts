import type {
  ActionResult,
  CreateSnapshotBody,
  DatasetSummary,
  PreviewRetentionBody,
  RemovalPreview,
  RetentionPolicy,
  RetentionPreview,
  RetentionSettings,
  SnapshotErrorCode,
  SnapshotList,
  SnapshotNamesBody,
  SnapshotSummary,
} from "@notlost/contracts";
import type { DiskErrorCode } from "../disks/index.ts";

/**
 * Why a snapshot call failed: one of the API's codes, the Pool's own refusal (such as `locked`), or `invalid-request`
 * for more than 500 `dataset@name` in one request, as a body the route refuses.
 */
export type SnapshotServiceErrorCode = SnapshotErrorCode | DiskErrorCode | "invalid-request";

export class SnapshotError extends Error {
  override name = "SnapshotError";
  readonly code: SnapshotServiceErrorCode;

  constructor(code: SnapshotServiceErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/**
 * The Pool's snapshots open in a Browse session, each as its full `dataset@name` (such as `tank/backups@autosnap_1`):
 * every dataset Browse listed or downloaded from in a snapshot view (snapshots 0005, browse 0006).
 */
export type ViewedProvider = (poolId: string) => ReadonlySet<string>;

/**
 * The Pool's retention policy and the datasets' own (snapshots 0002, 0005, 0006). Saving destroys nothing: the next prune
 * does. A save throws `confirmation-required` when a count of the edited dataset's effective policy goes down
 * without `confirmLowering`.
 */
export interface RetentionService {
  /** Works while the Pool is not imported. Throws `SnapshotError("not-found")`. */
  get(poolId: string): RetentionSettings;
  /** The Pool's policy; works while the Pool is not imported. */
  save(poolId: string, policy: RetentionPolicy, options: { readonly confirmLowering?: boolean }): RetentionSettings;
  /**
   * A dataset's own policy, or null for its parent's. Needs the Pool imported and touches its hand lease; throws
   * `dataset-not-found`, and `root-dataset` for the root, whose policy is the Pool's.
   */
  saveDataset(
    poolId: string,
    dataset: string,
    policy: RetentionPolicy | null,
    options: { readonly confirmLowering?: boolean },
  ): Promise<RetentionSettings>;
  /** `{ available: false }` while the Pool is not imported; otherwise touches the hand lease. */
  preview(poolId: string, body: PreviewRetentionBody): Promise<RetentionPreview>;
}

/**
 * Snapshots of a Pool, per dataset (snapshots 0001–0006). Every manual action requires the Pool imported and
 * touches its hand lease; every helper call of one Pool runs one at a time. Throws `SnapshotError`.
 */
export interface SnapshotService {
  /** The pool's datasets in `zfs list` order, for the scope pickers. */
  listDatasets(poolId: string): Promise<DatasetSummary[]>;
  /** The whole Pool without `dataset`, else that dataset's own snapshots; throws `dataset-not-found`. */
  list(poolId: string, scope: { readonly dataset?: string }): Promise<SnapshotList>;
  create(poolId: string, body: CreateSnapshotBody): Promise<SnapshotSummary>;
  previewRemoval(poolId: string, request: SnapshotNamesBody): Promise<RemovalPreview>;
  remove(poolId: string, request: SnapshotNamesBody): Promise<ActionResult[]>;
  protect(poolId: string, request: SnapshotNamesBody): Promise<ActionResult[]>;
  unprotect(poolId: string, request: SnapshotNamesBody): Promise<ActionResult[]>;
  readonly retention: RetentionService;
  /** Internal, for Browse; on no route. Returns the unregister. Without a provider nothing counts as viewed. */
  registerViewedProvider(provider: ViewedProvider): () => void;
}
