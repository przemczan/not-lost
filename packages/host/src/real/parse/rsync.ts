import type { RsyncEvent, RsyncLogKind, RsyncStats } from "../../ports/rsync.ts";
import { parseCount, required } from "./text.ts";

// rsync prints the rate with 1024-based units (`kB/s` is 1024 bytes).
const RATE_UNITS: Record<string, number> = { "B/s": 1, "kB/s": 1024, "MB/s": 1024 ** 2, "GB/s": 1024 ** 3, "TB/s": 1024 ** 4 };

const PROGRESS_LINE = /^\s*([\d,]+)\s+(\d+)%\s+([\d.]+)([kMGT]?B\/s)\s+\d+:\d+:\d+/;
// `>f+++++++++ path`: direction (< > c h .), file type, then nine attribute flags.
const ITEMIZED_LINE = /^([<>ch.])([fdLDS])([.+?a-zA-Z]{9}) (.+)$/;
const DELETING_LINE = /^\*deleting\s+(.+)$/;

export type RsyncLine = RsyncEvent | { readonly type: "stat"; readonly name: StatName; readonly value: number } | null;
export type StatName = "filesTransferred" | "bytesTransferred" | "filesDeleted";

const STAT_LINES: readonly (readonly [RegExp, StatName])[] = [
  [/^Number of (?:regular )?files transferred: ([\d,]+)/, "filesTransferred"],
  [/^Total transferred file size: ([\d,]+)/, "bytesTransferred"],
  [/^Number of deleted files: ([\d,]+)/, "filesDeleted"],
];

function logEvent(kind: RsyncLogKind, text: string): RsyncEvent {
  return { type: "log", kind, text };
}

/** Classifies one line of rsync output. Lines that carry nothing the app uses give `null`. */
export function parseRsyncLine(source: "stdout" | "stderr", line: string): RsyncLine {
  if (source === "stderr") return logEvent("error", line);

  const progress = PROGRESS_LINE.exec(line);
  if (progress) {
    const [, bytes, percent, rate, unit] = progress;
    return {
      type: "progress",
      bytes: parseCount(required(bytes)),
      percent: Number(percent),
      bytesPerSecond: Math.round(Number(rate) * (RATE_UNITS[required(unit)] ?? 1)),
    };
  }

  const deleting = DELETING_LINE.exec(line);
  if (deleting) return logEvent("deleted", required(deleting[1]));

  const itemized = ITEMIZED_LINE.exec(line);
  if (itemized) {
    const [, direction, type, , path] = itemized;
    // Directories and attribute-only changes (`.`) are not copied files.
    if (direction === "." || direction === "h" || type === "d") return null;
    return logEvent("copied", required(path));
  }

  for (const [pattern, name] of STAT_LINES) {
    const match = pattern.exec(line);
    if (match) return { type: "stat", name, value: parseCount(required(match[1])) };
  }
  return null;
}

export class RsyncStatsCollector {
  private readonly values: Record<StatName, number | null> = { filesTransferred: null, bytesTransferred: null, filesDeleted: null };
  private deletedLines = 0;

  add(line: RsyncLine): void {
    if (line === null) return;
    if (line.type === "stat") this.values[line.name] = line.value;
    else if (line.type === "log" && line.kind === "deleted") this.deletedLines += 1;
  }

  /** rsync before 3.1 has no deleted-files stat, so fall back to counting `*deleting` lines. */
  stats(): RsyncStats {
    return {
      filesTransferred: this.values.filesTransferred ?? 0,
      bytesTransferred: this.values.bytesTransferred ?? 0,
      filesDeleted: this.values.filesDeleted ?? this.deletedLines,
    };
  }
}
