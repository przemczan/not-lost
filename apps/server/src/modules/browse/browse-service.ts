import { pipeline, Transform } from "node:stream";
import type { BrowseScope, BrowseView, FileEntry, FileListingPage, HelperArguments, ListFilesQuery } from "@notlost/contracts";
import type { FileRead, HelperClient } from "../../helper/index.ts";
import { systemTimers, type TimerHandle, type Timers } from "../sync/runs/env.ts";
import type { ViewedProvider } from "../snapshots/index.ts";
import { toBrowseError, type BrowseAction } from "./errors.ts";
import {
  childDatasetPaths,
  datasetAt,
  datasetsBelow,
  isBrowsable,
  listingKey,
  pageOf,
  placeDatasets,
  toBrowseEntry,
  toListing,
  type Dataset,
  type Listing,
  type PlacedDataset,
} from "./listing.ts";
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

/** The scope a request browses, checked against the pool's datasets (browse 0006). */
interface ResolvedScope {
  /** The scope's root dataset: the pool's root dataset for the whole disk. */
  readonly dataset: string;
  /** The scope's root and the mounted datasets below it, where they sit in the view. */
  readonly placed: readonly PlacedDataset[];
}

const scopeOf = (target: BrowseTarget): BrowseScope => ({ dataset: target.dataset ?? null });

const viewOf = (target: BrowseTarget): BrowseView => (target.snapshot === undefined ? {} : { snapshot: target.snapshot });

function helperTarget(scope: ResolvedScope, target: BrowseTarget): FileTarget {
  return { dataset: scope.dataset, view: target.snapshot === undefined ? "live" : { snapshot: target.snapshot }, path: target.path };
}

/** The dataset the target's path is in. */
const datasetOf = (scope: ResolvedScope, target: BrowseTarget): string => datasetAt(scope.placed, target.path) ?? scope.dataset;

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

/**
 * Records a stat or a read in a snapshot view as `dataset@name` of the path's dataset, before the helper is asked, so
 * the snapshot isn't removed while it is read.
 */
function markViewed(session: BrowseSession, scope: ResolvedScope, target: BrowseTarget): void {
  if (target.snapshot !== undefined) session.viewedSnapshots.add(`${datasetOf(scope, target)}@${target.snapshot}`);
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
      const scope = scopeOf(query);
      const view = viewOf(query);
      const key = listingKey(scope, view, query.path);
      // Page 1 always reads the folder again, so a refresh shows what changed; later pages page through that read.
      let listing = query.page === 1 ? undefined : session.listings.get(key);
      if (listing === undefined) {
        listing = await this.#sessions.guarded(session, LIST_LIMIT_MS, (signal) => this.#readListing(session, query, signal));
        session.listings.set(key, listing);
      }
      return pageOf(listing, scope, view, query.path, query.page);
    });
  }

  async statFile(diskId: string, target: BrowseTarget): Promise<DownloadableFile> {
    return this.#mapped(diskId, "read", async (session) => {
      const { entry } = await this.#sessions.guarded(session, LIST_LIMIT_MS, async (signal) => {
        const scope = await this.#scope(session, target.dataset, signal, false);
        markViewed(session, scope, target);
        return this.#helper.call("files.stat", helperTarget(scope, target), { signal });
      });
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
      const scope = await this.#sessions.guarded(session, LIST_LIMIT_MS, (scoping) => this.#scope(session, target.dataset, scoping, false));
      markViewed(session, scope, target);
      return this.#openRead(session, helperTarget(scope, target), range, signal);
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

  /**
   * Reads a folder. In a snapshot view it records the path's dataset as viewed when it holds the snapshot, and for a
   * dataset without it lists the datasets below that hold it (browse 0006).
   */
  async #readListing(session: BrowseSession, target: BrowseTarget, signal: AbortSignal): Promise<Listing> {
    const scope = await this.#scope(session, target.dataset, signal, true);
    const dataset = datasetOf(scope, target);
    let holding: ReadonlySet<string> = new Set();
    if (target.snapshot !== undefined) {
      holding = await this.#holding(session, scope, target.snapshot, signal);
      if (holding.has(dataset)) session.viewedSnapshots.add(`${dataset}@${target.snapshot}`);
    }
    const datasetPaths = childDatasetPaths(scope.placed);
    const listing = this.#helper.listFiles(helperTarget(scope, target), { signal });
    const entries = [];
    for await (const batch of listing) for (const entry of batch) entries.push(toBrowseEntry(entry, target.path, datasetPaths));
    const { truncated, notInSnapshot } = listing;
    return toListing(entries, {
      truncated,
      notInSnapshot,
      inSnapshotBelow: notInSnapshot ? datasetsBelow(scope.placed, dataset, holding) : [],
    });
  }

  /**
   * Checks the scope against the pool's datasets: `dataset-not-found` for a dataset the pool doesn't have,
   * `not-browsable` for a volume or a dataset that isn't mounted. `fresh` reads the datasets again.
   */
  async #scope(session: BrowseSession, dataset: string | undefined, signal: AbortSignal, fresh: boolean): Promise<ResolvedScope> {
    const datasets = await this.#datasets(session, signal, fresh);
    const name = dataset ?? session.poolName;
    const root = datasets.find((candidate) => candidate.name === name);
    if (root === undefined) throw new BrowseError("dataset-not-found", `The disk has no dataset ${name}.`);
    if (!isBrowsable(root)) {
      const why = root.type === "volume" ? "is a volume: it has no files" : "is not mounted, so it can't be browsed";
      throw new BrowseError("not-browsable", `Dataset ${name} ${why}.`);
    }
    return { dataset: name, placed: placeDatasets(datasets, root) };
  }

  #datasets(session: BrowseSession, signal: AbortSignal, fresh: boolean): Promise<readonly Dataset[]> {
    if (!fresh && session.datasets !== null) return session.datasets;
    const reading = this.#helper.call("zfs.listDatasets", { pool: session.poolName }, { signal }).then(({ datasets }) => datasets);
    session.datasets = reading;
    // A failed read is tried again by the next request.
    reading.catch(() => {
      if (session.datasets === reading) session.datasets = null;
    });
    return reading;
  }

  /** The scope's datasets that hold the snapshot; `snapshot-not-found` when none does. */
  async #holding(session: BrowseSession, scope: ResolvedScope, snapshot: string, signal: AbortSignal): Promise<ReadonlySet<string>> {
    const { snapshots } = await this.#helper.call("zfs.listSnapshots", { pool: session.poolName }, { signal });
    const inScope = (dataset: string): boolean => dataset === scope.dataset || dataset.startsWith(`${scope.dataset}/`);
    const holding = new Set(snapshots.filter((found) => found.name === snapshot && inScope(found.dataset)).map((found) => found.dataset));
    if (holding.size === 0) {
      const message =
        scope.dataset === session.poolName
          ? "The disk has no snapshot of that name."
          : `Neither ${scope.dataset} nor any dataset below it has a snapshot of that name.`;
      throw new BrowseError("snapshot-not-found", message);
    }
    return holding;
  }

  /**
   * Opens the read on the helper and hands back its bytes through a stream that the session's end, the request's
   * signal, or a minute without a byte destroys; destroying it closes the file on the helper.
   */
  async #openRead(session: BrowseSession, target: FileTarget, range: OpenRead["range"], signal: AbortSignal): Promise<OpenRead> {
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
      const opening = this.#helper.readFile({ ...target, range }, { signal: controller.signal });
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

/** Browsing disks' files (browse 0001-0006). Registers its viewed snapshots with the snapshots service. */
export function createBrowseService(options: BrowseServiceOptions): BrowseService {
  return new Browse(options);
}
