import { pipeline, Transform } from "node:stream";
import type { BrowseView, FileEntry, FileListingPage, HelperArguments, ListFilesQuery } from "@notlost/contracts";
import type { FileRead, HelperClient } from "../../helper/index.ts";
import { systemTimers, type TimerHandle, type Timers } from "../sync/runs/env.ts";
import type { ViewedProvider } from "../snapshots/index.ts";
import { toBrowseError, type BrowseAction } from "./errors.ts";
import { childDatasetPaths, listingKey, pageOf, toBrowseEntry, toListing, type Listing } from "./listing.ts";
import { BrowseSessions, whenAborted, type BrowseDisks, type BrowseSession } from "./sessions.ts";
import { BrowseError, type BrowseService, type BrowseTarget, type DownloadableFile, type OpenRead } from "./types.ts";

/** A listing gets this long in total, a download this long without a byte (browse 0002: every read has a timeout). */
export const LIST_LIMIT_MS = 60_000;
export const DOWNLOAD_IDLE_LIMIT_MS = 60_000;

export interface BrowseServiceOptions {
  readonly helper: Pick<HelperClient, "call" | "listFiles" | "readFile">;
  readonly disks: BrowseDisks;
  /** Where the viewed snapshots are reported, so a snapshot open in Browse is not removed. */
  readonly snapshots?: { registerViewedProvider(provider: ViewedProvider): () => void };
  /** Default: the system's, looked up at each call so fake timers apply. */
  readonly timers?: Timers;
}

type FileTarget = HelperArguments<"files.stat">;

const viewOf = (target: BrowseTarget): BrowseView => (target.snapshot === undefined ? {} : { snapshot: target.snapshot });

function helperTarget(session: BrowseSession, target: BrowseTarget): FileTarget {
  return { pool: session.poolName, view: target.snapshot === undefined ? "live" : { snapshot: target.snapshot }, path: target.path };
}

const lastPart = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** Why a stat'ed entry can't be downloaded, in words for the message. */
function refusalOf(entry: FileEntry): string | null {
  if (!entry.nameIsUtf8) return "Its name is not valid UTF-8.";
  if (entry.kind === "symlink") return "It is a symbolic link, which is never followed.";
  if (entry.kind === "special") return "It is a special file, such as a pipe or a device, which is never opened.";
  if (entry.kind === "directory") return "It is a folder; only single files can be downloaded.";
  if (entry.error !== null) return `It can't be read: ${entry.error}.`;
  return null;
}

class Browse implements BrowseService {
  readonly #helper: BrowseServiceOptions["helper"];
  readonly #timers: Timers;
  readonly #sessions: BrowseSessions;
  readonly #unregister: () => void;

  constructor(options: BrowseServiceOptions) {
    this.#helper = options.helper;
    this.#timers = options.timers ?? systemTimers;
    this.#sessions = new BrowseSessions(options.disks, this.#timers);
    this.#unregister = options.snapshots?.registerViewedProvider((diskId) => this.viewedSnapshots(diskId)) ?? (() => undefined);
  }

  async listFiles(diskId: string, query: ListFilesQuery): Promise<FileListingPage> {
    return this.#mapped(diskId, "list", async (session) => {
      const view = viewOf(query);
      if (view.snapshot !== undefined) session.viewedSnapshots.add(view.snapshot);
      const key = listingKey(view, query.path);
      // Page 1 always reads the folder again, so a refresh shows what changed; later pages page through that read.
      let listing = query.page === 1 ? undefined : session.listings.get(key);
      if (listing === undefined) {
        listing = await this.#sessions.guarded(session, LIST_LIMIT_MS, (signal) => this.#readListing(session, query, signal));
        session.listings.set(key, listing);
      }
      return pageOf(listing, view, query.path, query.page);
    });
  }

  async statFile(diskId: string, target: BrowseTarget): Promise<DownloadableFile> {
    return this.#mapped(diskId, "read", async (session) => {
      if (target.snapshot !== undefined) session.viewedSnapshots.add(target.snapshot);
      const { entry } = await this.#sessions.guarded(session, LIST_LIMIT_MS, (signal) =>
        this.#helper.call("files.stat", helperTarget(session, target), { signal }),
      );
      const refusal = refusalOf(entry);
      if (refusal !== null) throw new BrowseError("not-downloadable", refusal);
      return {
        name: lastPart(target.path),
        sizeBytes: entry.size,
        modifiedAt: entry.modifiedAt === null ? null : new Date(entry.modifiedAt),
      };
    });
  }

  async readFile(diskId: string, target: BrowseTarget, range: OpenRead["range"], signal: AbortSignal): Promise<OpenRead> {
    return this.#mapped(diskId, "read", async (session) => {
      if (range.length === 0) throw new BrowseError("invalid-request", "An empty range has nothing to read.");
      if (target.snapshot !== undefined) session.viewedSnapshots.add(target.snapshot);
      return this.#openRead(session, target, range, signal);
    });
  }

  endBrowsing(diskId: string): void {
    try {
      this.#sessions.end(diskId);
    } catch (error) {
      throw toBrowseError(error, null, "list");
    }
  }

  viewedSnapshots(diskId: string): ReadonlySet<string> {
    return this.#sessions.viewed(diskId);
  }

  close(): void {
    this.#unregister();
    this.#sessions.close();
  }

  /** Enters the disk's session and runs `work` in it; whatever fails reaches the caller as a `BrowseError`. */
  async #mapped<T>(diskId: string, action: BrowseAction, work: (session: BrowseSession) => Promise<T>): Promise<T> {
    let pool: string | null = null;
    try {
      const session = this.#sessions.enter(diskId);
      pool = session.poolName;
      return await work(session);
    } catch (error) {
      throw toBrowseError(error, pool, action);
    }
  }

  async #readListing(session: BrowseSession, target: BrowseTarget, signal: AbortSignal): Promise<Listing> {
    const datasetPaths = await this.#datasetPaths(session, signal);
    const listing = this.#helper.listFiles(helperTarget(session, target), { signal });
    const entries = [];
    for await (const batch of listing) for (const entry of batch) entries.push(toBrowseEntry(entry, target.path, datasetPaths));
    return toListing(entries, listing.truncated, listing.notInSnapshot);
  }

  #datasetPaths(session: BrowseSession, signal: AbortSignal): Promise<ReadonlySet<string>> {
    if (session.datasetPaths !== null) return session.datasetPaths;
    const reading = this.#helper
      .call("zfs.listDatasets", { pool: session.poolName }, { signal })
      .then(({ datasets }) => childDatasetPaths(datasets, session.poolName));
    session.datasetPaths = reading;
    // A failed read is tried again by the next listing.
    reading.catch(() => {
      if (session.datasetPaths === reading) session.datasetPaths = null;
    });
    return reading;
  }

  /**
   * Opens the read on the helper and hands back its bytes through a stream that the session's end, the request's
   * signal, or a minute without a byte destroys; destroying it closes the file on the helper.
   */
  async #openRead(session: BrowseSession, target: BrowseTarget, range: OpenRead["range"], signal: AbortSignal): Promise<OpenRead> {
    const controller = new AbortController();
    const release = this.#sessions.holdDownload(session, controller);
    const abortWithRequest = (): void => {
      controller.abort(new BrowseError("session-ended", "The download was cancelled."));
    };
    let idle: TimerHandle | undefined;
    const armIdle = (): void => {
      if (idle !== undefined) this.#timers.clearTimeout(idle);
      idle = this.#timers.setTimeout(() => {
        controller.abort(new BrowseError("timed-out", "The disk did not send any data for a minute."));
      }, DOWNLOAD_IDLE_LIMIT_MS);
    };
    const cleanUp = (): void => {
      if (idle !== undefined) this.#timers.clearTimeout(idle);
      signal.removeEventListener("abort", abortWithRequest);
      release();
    };
    if (signal.aborted) abortWithRequest();
    else signal.addEventListener("abort", abortWithRequest, { once: true });
    armIdle();

    let read: FileRead;
    try {
      const opening = this.#helper.readFile({ ...helperTarget(session, target), range }, { signal: controller.signal });
      // A read that opens after the abort is closed at once.
      void opening.then(
        (late) => {
          if (controller.signal.aborted) late.stream.destroy();
        },
        () => undefined,
      );
      read = await Promise.race([opening, whenAborted(controller.signal)]);
    } catch (error) {
      cleanUp();
      throw controller.signal.aborted && controller.signal.reason instanceof BrowseError ? controller.signal.reason : error;
    }

    const counted = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        armIdle();
        callback(null, chunk);
      },
    });
    const destroyOnAbort = (): void => {
      counted.destroy(controller.signal.reason instanceof Error ? controller.signal.reason : new Error("Aborted."));
    };
    controller.signal.addEventListener("abort", destroyOnAbort, { once: true });
    if (controller.signal.aborted) destroyOnAbort();
    counted.once("close", () => {
      controller.signal.removeEventListener("abort", destroyOnAbort);
      cleanUp();
    });
    pipeline(read.stream, counted, () => undefined);
    return { sizeBytes: read.size, range: read.range, stream: counted };
  }
}

/** Browsing disks' files (browse 0001-0005). Registers its viewed snapshots with the snapshots service. */
export function createBrowseService(options: BrowseServiceOptions): BrowseService {
  return new Browse(options);
}
