export interface RsyncRequest {
  /** The directory whose contents are copied. */
  readonly source: string;
  readonly destination: string;
  /** Delete files on the destination that are gone from the source. */
  readonly mirror: boolean;
  readonly excludes: readonly string[];
  readonly dryRun: boolean;
}

export type RsyncLogKind = "copied" | "deleted" | "error";

export type RsyncEvent =
  | {
      readonly type: "progress";
      /** Bytes transferred so far in the whole run. */
      readonly bytes: number;
      readonly percent: number;
      readonly bytesPerSecond: number;
    }
  | { readonly type: "log"; readonly kind: RsyncLogKind; readonly text: string };

export interface RsyncStats {
  readonly filesTransferred: number;
  /** Exact bytes (`--stats` without `-h`). */
  readonly bytesTransferred: number;
  readonly filesDeleted: number;
}

export interface RsyncResult {
  /** `null` when rsync was stopped by a signal. Mapping exit codes to a run status belongs to the Sync Task. */
  readonly exitCode: number | null;
  readonly cancelled: boolean;
  readonly stats: RsyncStats;
}

export interface RsyncRun {
  /** Ends when rsync ends. Not consuming it does not block the run. */
  readonly events: AsyncIterable<RsyncEvent>;
  cancel(): void;
  readonly result: Promise<RsyncResult>;
}

export interface RsyncPort {
  /** `result` rejects `CommandNotFound` when rsync is missing. */
  start(request: RsyncRequest): RsyncRun;
}
