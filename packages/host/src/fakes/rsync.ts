import type { RsyncEvent, RsyncPort, RsyncRequest, RsyncResult, RsyncRun } from "../ports/rsync.ts";
import { AsyncQueue } from "../util/asyncQueue.ts";

/** Relative file path to size in bytes. */
export type FakeTree = Record<string, number>;

export interface ScriptedFailure {
  readonly exitCode: number;
  /** Lines rsync writes to stderr before it ends. */
  readonly errors: readonly string[];
}

const trimSlashes = (directory: string) => (directory.length > 1 ? directory.replace(/\/+$/, "") : directory);
const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve));

function globToRegExp(pattern: string): RegExp {
  const source = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*|\*|\?/g, (token) => (token === "**" ? ".*" : token === "*" ? "[^/]*" : "[^/]"));
  return new RegExp(`^${source}$`);
}

/** The common subset of rsync's patterns: a pattern with no `/` matches any path component, one with `/` matches from the root. */
function isExcluded(path: string, patterns: readonly string[]): boolean {
  const parts = path.split("/");
  return patterns.some((pattern) => {
    const anchored = pattern.startsWith("/");
    const bare = pattern.replace(/^\//, "").replace(/\/$/, "");
    const matcher = globToRegExp(bare);
    if (bare.includes("/")) return parts.some((_, index) => matcher.test(parts.slice(0, index + 1).join("/")));
    return anchored ? matcher.test(parts[0] ?? "") : parts.some((part) => matcher.test(part));
  });
}

/** An in-memory rsync over scripted directory trees. It emits the same events and stats as the real adapter. */
export class FakeRsyncPort implements RsyncPort {
  private readonly trees = new Map<string, FakeTree>();
  private scriptedFailure: ScriptedFailure | null = null;
  readonly started: RsyncRequest[] = [];

  setTree(directory: string, tree: FakeTree): void {
    this.trees.set(trimSlashes(directory), { ...tree });
  }

  tree(directory: string): FakeTree | undefined {
    return this.trees.get(trimSlashes(directory));
  }

  /** The next run ends with this exit code and error lines, and changes nothing. */
  failNext(failure: ScriptedFailure): void {
    this.scriptedFailure = failure;
  }

  start(request: RsyncRequest): RsyncRun {
    this.started.push(request);
    const events = new AsyncQueue<RsyncEvent>();
    let cancelled = false;
    const failure = this.scriptedFailure;
    this.scriptedFailure = null;
    const result = this.run(request, events, () => cancelled, failure).finally(() => events.close());
    return { events, cancel: () => (cancelled = true), result };
  }

  private async run(
    request: RsyncRequest,
    events: AsyncQueue<RsyncEvent>,
    isCancelled: () => boolean,
    failure: ScriptedFailure | null,
  ): Promise<RsyncResult> {
    const none = { filesTransferred: 0, bytesTransferred: 0, filesDeleted: 0 };
    await nextTick();
    if (isCancelled()) return { exitCode: null, cancelled: true, stats: none };

    const source = this.trees.get(trimSlashes(request.source));
    const error =
      failure ??
      (source === undefined
        ? { exitCode: 23, errors: [`rsync: change_dir "${request.source}" failed: No such file or directory (2)`] }
        : null);
    if (error) {
      for (const text of error.errors) events.push({ type: "log", kind: "error", text });
      return { exitCode: error.exitCode, cancelled: false, stats: none };
    }

    const destinationPath = trimSlashes(request.destination);
    const destination: FakeTree = { ...this.trees.get(destinationPath) };
    const included = Object.entries(source ?? {})
      .filter(([path]) => !isExcluded(path, request.excludes))
      .toSorted(([a], [b]) => a.localeCompare(b));
    const toCopy = included.filter(([path, size]) => destination[path] !== size);
    const toDelete = request.mirror
      ? Object.keys(destination)
          .filter((path) => !(path in (source ?? {})) && !isExcluded(path, request.excludes))
          .toSorted()
      : [];
    const totalBytes = toCopy.reduce((sum, [, size]) => sum + size, 0);

    let bytes = 0;
    for (const [path, size] of toCopy) {
      await nextTick();
      if (isCancelled()) return { exitCode: null, cancelled: true, stats: none };
      bytes += size;
      events.push({ type: "log", kind: "copied", text: path });
      events.push({ type: "progress", bytes, percent: totalBytes === 0 ? 100 : Math.floor((bytes * 100) / totalBytes), bytesPerSecond: 0 });
      destination[path] = size;
    }
    for (const path of toDelete) {
      events.push({ type: "log", kind: "deleted", text: path });
      delete destination[path];
    }
    if (!request.dryRun) this.trees.set(destinationPath, destination);
    return {
      exitCode: 0,
      cancelled: false,
      stats: { filesTransferred: toCopy.length, bytesTransferred: totalBytes, filesDeleted: toDelete.length },
    };
  }
}
