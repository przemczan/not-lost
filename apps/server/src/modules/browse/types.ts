import type { Readable } from "node:stream";
import type { BrowseErrorCode, FileListingPage, ListFilesQuery } from "@notlost/contracts";

/**
 * The scope, view and path a request names: `dataset` undefined is the whole Pool (its root dataset), `snapshot`
 * undefined the live view, and `path` is relative to the scope's root (browse 0006).
 */
export interface BrowseTarget {
  readonly dataset?: string | undefined;
  readonly snapshot?: string | undefined;
  readonly path: string;
}

export class BrowseError extends Error {
  override name = "BrowseError";
  readonly code: BrowseErrorCode;

  constructor(code: BrowseErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** A regular file with a UTF-8 name, checked with `files.stat` before it is read. */
export interface DownloadableFile {
  /** The last part of the path. */
  readonly name: string;
  readonly sizeBytes: number;
  readonly modifiedAt: Date | null;
}

/** An open read: `stream` carries `range.length` bytes, and is destroyed with an error when the session ends. */
export interface OpenRead {
  /** The file's whole size, as the helper saw it when it opened the file. */
  readonly sizeBytes: number;
  readonly range: { readonly start: number; readonly length: number };
  readonly stream: Readable;
}

/**
 * Browsing a Pool's files (browse 0001-0006). Every call first checks the Pool is imported and unlocked, never waking
 * it, then opens or reuses the Pool's one browse session and touches its lease. Every failure is a `BrowseError`.
 */
export interface BrowseService {
  listFiles(poolId: string, query: ListFilesQuery): Promise<FileListingPage>;
  /** Throws `BrowseError("not-downloadable")` for anything but a regular file with a UTF-8 name. */
  statFile(poolId: string, target: BrowseTarget): Promise<DownloadableFile>;
  /** `signal` is the request's: aborting it closes the file on the helper. */
  readFile(poolId: string, target: BrowseTarget, range: OpenRead["range"], signal: AbortSignal): Promise<OpenRead>;
  /** Ends the Pool's browse session, if any, through `disks.endBrowsing`. */
  endBrowsing(poolId: string): void;
  /**
   * The snapshots read in the Pool's open session, as `dataset@name` for each dataset listed or downloaded from in a
   * snapshot view; empty without a session.
   */
  viewedSnapshots(poolId: string): ReadonlySet<string>;
  /** Ends every session and its timers. */
  close(): void;
}
