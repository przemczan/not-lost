import type { RsyncEvent, RsyncPort, RsyncRequest, RsyncResult, RsyncRun } from "../ports/rsync.ts";
import { CommandCancelled } from "../errors.ts";
import { RsyncStatsCollector, parseRsyncLine } from "./parse/rsync.ts";
import type { CommandRunner } from "./runner.ts";
import { AsyncQueue } from "../util/asyncQueue.ts";
import { RSYNC_TIMEOUT_MS } from "./timeouts.ts";

/** Relative, so rsync keeps it beside each file being copied and excludes it from transfer and deletion. */
const RSYNC_PARTIAL_DIR = ".rsync-partial";

/**
 * Archive, partial, exact-byte stats (no `-h`: the UI formats sizes), overall progress and an itemized line per file.
 * A partial file waits in its own folder: plain `--partial` would put it in place of the file's last whole copy when a
 * run is interrupted. The source ends with `/` so its contents are copied, and `--` keeps a path from being read as an
 * option.
 */
export function rsyncArgv({ source, destination, mirror, excludes, dryRun }: RsyncRequest): string[] {
  return [
    "rsync",
    "-a",
    `--partial-dir=${RSYNC_PARTIAL_DIR}`,
    "--stats",
    "--info=progress2",
    "--out-format=%i %n",
    ...(mirror ? ["--delete"] : []),
    ...(dryRun ? ["--dry-run"] : []),
    ...excludes.map((pattern) => `--exclude=${pattern}`),
    "--",
    source.endsWith("/") ? source : `${source}/`,
    destination,
  ];
}

export class RealRsyncPort implements RsyncPort {
  private readonly runner: CommandRunner;

  constructor({ runner }: { readonly runner: CommandRunner }) {
    this.runner = runner;
  }

  start(request: RsyncRequest): RsyncRun {
    const events = new AsyncQueue<RsyncEvent>();
    const stats = new RsyncStatsCollector();
    const handle = this.runner.stream(rsyncArgv(request), {
      timeoutMs: RSYNC_TIMEOUT_MS,
      onLine: ({ source, text }) => {
        const line = parseRsyncLine(source, text);
        stats.add(line);
        if (line !== null && line.type !== "stat") events.push(line);
      },
    });
    const result = handle.done.then(
      ({ exitCode }): RsyncResult => ({ exitCode, cancelled: false, stats: stats.stats() }),
      (error: unknown): RsyncResult => {
        if (error instanceof CommandCancelled) return { exitCode: null, cancelled: true, stats: stats.stats() };
        throw error;
      },
    );
    const closeEvents = () => events.close();
    result.then(closeEvents, closeEvents);
    return { events, cancel: () => handle.cancel(), result };
  }
}
