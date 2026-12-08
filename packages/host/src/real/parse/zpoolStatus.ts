import type { PoolHealthState, PoolScan, PoolScanKind } from "../../ports/fileSystem.ts";
import { parseLeafRows } from "./zpool.ts";

/** One leaf of the config tree of `zpool status -p <pool>`. */
export interface ParsedStatusLeaf {
  /** As printed: a path with `-P`, a vdev GUID with `-g`, or the GUID of a leaf whose device is gone. */
  readonly name: string;
  readonly state: PoolHealthState;
  readonly readErrors: number;
  readonly writeErrors: number;
  readonly checksumErrors: number;
  /** Its device is gone: it is shown by its GUID or with `was <path>`, or it is unavailable or removed. */
  readonly missing: boolean;
  /**
   * Its side of the `replacing-N` vdev it is in: `"old"` its first child, `"new"` a later one, `null` outside one.
   * Read with `-P` only: `-g` names that vdev by its GUID, so every leaf of a `-g` tree has `null`.
   */
  readonly replacing: "old" | "new" | null;
}

export interface ParsedPoolStatus {
  readonly state: PoolHealthState;
  readonly leaves: ParsedStatusLeaf[];
  readonly scan: PoolScan | null;
  readonly dataErrors: number;
  readonly message: string | null;
}

const HEALTH_STATES: Record<string, PoolHealthState> = {
  ONLINE: "online",
  DEGRADED: "degraded",
  FAULTED: "faulted",
  OFFLINE: "offline",
  UNAVAIL: "unavailable",
  REMOVED: "removed",
  SUSPENDED: "suspended",
  // A spare's states: it is there, waiting or standing in.
  AVAIL: "online",
  INUSE: "online",
};

function healthState(text: string): PoolHealthState {
  const state = HEALTH_STATES[text];
  if (state === undefined) throw new Error(`Unknown zpool state: ${text}`);
  return state;
}

const SUFFIXES = "BKMGTPE";

/** A number as ZFS prints it: exact with `-p`, else such as `1.50M` (powers of 1024). */
export function parseNiceNumber(text: string): number {
  const match = /^(\d+(?:\.\d+)?)([KMGTPE])?B?$/.exec(text.trim());
  if (match === null) throw new Error(`Not a ZFS number: ${text}`);
  return Math.round(Number(match[1]) * 1024 ** SUFFIXES.indexOf(match[2] ?? "B"));
}

const COUNTS = /^\s+(\d+(?:\.\d+)?[KMGTPE]?)\s+(\d+(?:\.\d+)?[KMGTPE]?)\s+(\d+(?:\.\d+)?[KMGTPE]?)(?:\s+(.*))?$/;

/**
 * The top-level fields of a pool's block (`state:`, `status:`, `scan:` …), each with its continuation lines, which ZFS
 * indents with a tab. A field's own line is indented with spaces only.
 */
function fields(block: string): Map<string, string> {
  const result = new Map<string, string>();
  let current: string | null = null;
  for (const line of block.split("\n")) {
    const field = /^ *([a-z_]+): ?(.*)$/.exec(line);
    if (field !== null) {
      current = field[1] ?? "";
      result.set(current, field[2] ?? "");
    } else if (current !== null && current !== "config" && line.startsWith("\t")) {
      result.set(current, `${result.get(current) ?? ""}\n${line.trim()}`);
    } else if (line.trim() === "" && current !== "config") {
      current = null;
    }
  }
  return result;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DATE = String.raw`[A-Z][a-z]{2} [A-Z][a-z]{2} +\d{1,2} \d{1,2}:\d{2}:\d{2} \d{4}`;

/** A date as `ctime` prints it, such as `Sun Dec  6 10:00:01 2026`, in the host's local time; ISO 8601 UTC. */
export function parseZfsDate(text: string): string {
  const match = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) +(\d{1,2}) (\d{1,2}):(\d{2}):(\d{2}) (\d{4})$/.exec(text.trim());
  const month = MONTHS.indexOf(match?.[1] ?? "");
  if (match === null || month < 0) throw new Error(`Cannot parse ZFS date: ${text}`);
  const [day, hours, minutes, seconds, year] = match.slice(2).map(Number);
  return new Date(year ?? 0, month, day, hours, minutes, seconds).toISOString();
}

const kindOf = (word: string): PoolScanKind => (word.startsWith("scrub") ? "scrub" : "resilver");

/** The progress of a running scan: its `% done`, else issued over total bytes. */
function runningProgress(text: string): number {
  const done = /([\d.]+)% done/.exec(text);
  if (done !== null) return Math.min(1, Number(done[1]) / 100);
  const issued = /(\S+) \/ (\S+) issued/.exec(text) ?? /(\S+) issued at \S+, (\S+) total/.exec(text);
  if (issued === null) return 0;
  const total = parseNiceNumber(issued[2] ?? "0");
  return total === 0 ? 0 : Math.min(1, parseNiceNumber(issued[1] ?? "0") / total);
}

/**
 * The `scan:` field: the last or running scrub or resilver, `null` when none was ever requested. A sequential resilver
 * names its vdev (`resilvered (mirror-0) …`); a paused scrub counts as running.
 */
export function parseScan(text: string | undefined): PoolScan | null {
  if (text === undefined || text.startsWith("none requested")) return null;
  const finished = new RegExp(
    String.raw`^(scrub repaired|resilvered)(?: \([^)]*\))? (\S+) in (?:(\d+) days? )?(\d+):(\d+):(\d+) with (\d+) errors on (${DATE})`,
  ).exec(text);
  if (finished !== null) {
    const [, word = "", repaired = "0", days = "0", hours = "0", minutes = "0", seconds = "0", errors = "0", date = ""] = finished;
    const finishedAt = parseZfsDate(date);
    const durationSeconds = ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
    return {
      kind: kindOf(word),
      state: "finished",
      progress: 1,
      startedAt: new Date(Date.parse(finishedAt) - durationSeconds * 1000).toISOString(),
      finishedAt,
      bytesRepaired: parseNiceNumber(repaired),
      errors: Number(errors),
    };
  }
  const canceled = new RegExp(String.raw`^(scrub|resilver)(?: \([^)]*\))? canceled on (${DATE})`).exec(text);
  if (canceled !== null) {
    // ZFS keeps only when a canceled scan ended.
    const at = parseZfsDate(canceled[2] ?? "");
    return { kind: kindOf(canceled[1] ?? ""), state: "canceled", progress: 0, startedAt: at, finishedAt: at, bytesRepaired: 0, errors: 0 };
  }
  const running =
    new RegExp(String.raw`^(scrub|resilver)(?: \([^)]*\))? in progress since (${DATE})`).exec(text) ??
    new RegExp(String.raw`^(scrub) paused since ${DATE}\s+scrub started on (${DATE})`).exec(text);
  if (running !== null) {
    const repaired = /(\S+) (?:repaired|resilvered),/.exec(text)?.[1];
    return {
      kind: kindOf(running[1] ?? ""),
      state: "running",
      progress: runningProgress(text),
      startedAt: parseZfsDate(running[2] ?? ""),
      finishedAt: null,
      bytesRepaired: repaired === undefined ? 0 : parseNiceNumber(repaired),
      errors: 0,
    };
  }
  return null;
}

function parseLeaves(block: string): ParsedStatusLeaf[] {
  return parseLeafRows(block).map(({ name, state: stateText, rest, replacing }) => {
    const counts = COUNTS.exec(rest);
    const state = healthState(stateText);
    const note = counts?.[4] ?? rest.trim();
    return {
      name,
      state,
      readErrors: parseNiceNumber(counts?.[1] ?? "0"),
      writeErrors: parseNiceNumber(counts?.[2] ?? "0"),
      checksumErrors: parseNiceNumber(counts?.[3] ?? "0"),
      missing: /^\d+$/.test(name) || note.startsWith("was ") || state === "unavailable" || state === "removed",
      replacing,
    };
  });
}

/**
 * Parses `zpool status -p <pool>` of one pool, with `-P -L` (leaves by path) or `-g` (leaves by vdev GUID): its state,
 * leaves in order, last or running scan, count of damaged files, and its `status:` and `action:` text.
 */
export function parsePoolStatus(output: string): ParsedPoolStatus {
  const start = output.search(/^\s*pool:\s/m);
  if (start < 0) throw new Error(`Cannot parse zpool status:\n${output}`);
  const block = output.slice(start);
  const field = fields(block);
  const stateText = field.get("state")?.trim();
  if (stateText === undefined) throw new Error(`Cannot parse zpool status:\n${output}`);
  const message = ["status", "action"]
    .map((name) => field.get(name)?.replaceAll(/\s+/g, " ").trim())
    .filter((text): text is string => text !== undefined && text !== "")
    .join(" ");
  return {
    state: healthState(stateText),
    leaves: parseLeaves(block),
    scan: parseScan(field.get("scan")?.trim()),
    dataErrors: Number(/^(\d+) data errors/.exec(field.get("errors") ?? "")?.[1] ?? 0),
    message: message === "" ? null : message,
  };
}
