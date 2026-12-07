import { PassThrough } from "node:stream";
import type { FileEntry, HelperArguments } from "@notlost/contracts";
import { HelperError, type FileListing, type FileRead, type HelperClient } from "../../helper/index.ts";
import type { KnownDisk, KnownDiskSeed } from "../disks/test-kit.ts";
import { SnapshotHarness } from "../snapshots/test-kit.ts";
import { createBrowseService } from "./browse-service.ts";
import type { BrowseService } from "./types.ts";

export function fileEntry(name: string, fields: Partial<FileEntry> = {}): FileEntry {
  return {
    name,
    nameIsUtf8: true,
    nameBase64: null,
    kind: "file",
    size: 1,
    modifiedAt: "2026-01-01T00:00:00.000Z",
    linkTarget: null,
    error: null,
    ...fields,
  };
}

/** What a fake folder answers: its entries, or `hang` for a disk that never answers, not even to an abort. */
export type FakeFolder =
  { readonly entries: readonly FileEntry[]; readonly truncated?: boolean; readonly notInSnapshot?: boolean } | "hang";

/** A read the test feeds: write bytes to `body`, end it, or watch it being destroyed. */
export interface FakeRead {
  readonly args: HelperArguments<"files.read">;
  readonly body: PassThrough;
  readonly signal: AbortSignal | undefined;
}

const viewKey = (view: HelperArguments<"files.list">["view"]): string => (view === "live" ? "live" : view.snapshot);

/**
 * The browse service over the snapshot harness (disk service on the fake host, fake helper client, fake timers), with
 * the helper's file operations faked here: folders by scope, view and path, stats by path, reads the test feeds by hand.
 */
export class BrowseHarness {
  readonly s = new SnapshotHarness();
  readonly folders = new Map<string, FakeFolder>();
  readonly stats = new Map<string, FileEntry>();
  readonly reads: FakeRead[] = [];
  /** Every `files.list`, as `dataset view:path`. */
  readonly listings: string[] = [];
  #browse: BrowseService | undefined;

  get browse(): BrowseService {
    this.#browse ??= createBrowseService({ helper: this.#helper(), disks: this.s.h.disks, snapshots: this.s.snapshots });
    return this.#browse;
  }

  async awakeDisk(seed: KnownDiskSeed = {}): Promise<KnownDisk> {
    return this.s.awakeDisk(seed);
  }

  /** A folder in a view; with `dataset`, only in that scope, else in any. */
  folder(path: string, folder: FakeFolder, view = "live", dataset?: string): void {
    this.folders.set(`${dataset ?? "*"} ${view}:${path}`, folder);
  }

  close(): void {
    this.#browse?.close();
    this.s.close();
  }

  #helper(): HelperClient {
    const base = this.s.h.client;
    const { stats, reads } = this;
    return {
      ...base,
      async call(operation, args, options) {
        if (operation !== "files.stat") return base.call(operation, args, options);
        const path = String(Reflect.get(args, "path"));
        const entry = stats.get(path);
        if (entry === undefined) throw new HelperError("NotFound", "No such file or directory.");
        // `files.stat` answers `{ entry }`; the generic signature can't see which operation this branch is.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion
        return { entry } as never;
      },
      listFiles: (args) => this.#list(args),
      readFile: async (args, options): Promise<FileRead> => {
        const body = new PassThrough();
        reads.push({ args, body, signal: options?.signal });
        const size = stats.get(args.path)?.size ?? 0;
        const start = args.range?.start ?? 0;
        const length = Math.min(args.range?.length ?? size - start, size - start);
        return { size, range: { start, length }, stream: body };
      },
    };
  }

  #list(args: HelperArguments<"files.list">): FileListing {
    const key = `${viewKey(args.view)}:${args.path}`;
    this.listings.push(`${args.dataset} ${key}`);
    const folder = this.folders.get(`${args.dataset} ${key}`) ?? this.folders.get(`* ${key}`);
    let truncated = false;
    let notInSnapshot = false;
    async function* batches(): AsyncGenerator<FileEntry[]> {
      if (folder === undefined) throw new HelperError("NotFound", "No such file or directory.");
      // A stuck disk that doesn't even notice the abort.
      if (folder === "hang") {
        await new Promise(() => undefined);
      } else {
        yield [...folder.entries];
        truncated = folder.truncated ?? false;
        notInSnapshot = folder.notInSnapshot ?? false;
      }
    }
    return {
      [Symbol.asyncIterator]: batches,
      get truncated() {
        return truncated;
      },
      get notInSnapshot() {
        return notInSnapshot;
      },
    };
  }
}
