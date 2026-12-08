import type { DiskProblemCode, PoolHealthState, PoolLayout, PoolScan, PoolScanKind, PoolState, PoolSummary } from "@notlost/contracts";
import { formatSize, problemLabels, type BadgeTone } from "../disks/index.ts";
import { formatDuration } from "../sync/index.ts";
import { formatTime } from "../ui/index.ts";

/** `/pools/:poolId`, or one of its tabs. */
export const poolPath = (poolId: string, tab = "") => `/pools/${encodeURIComponent(poolId)}${tab === "" ? "" : `/${tab}`}`;

export const layoutLabels: Record<PoolLayout, string> = { single: "Single", mirror: "Mirror" };

/** A Pool's or one of its disks' state, in ZFS's words. */
export const healthStateLabels: Record<PoolHealthState, string> = {
  online: "Online",
  degraded: "Degraded",
  faulted: "Faulted",
  offline: "Offline",
  unavailable: "Unavailable",
  removed: "Removed",
  suspended: "Suspended",
};

export const healthStateTones: Record<PoolHealthState, BadgeTone> = {
  online: "success",
  degraded: "warning",
  faulted: "danger",
  offline: "neutral",
  unavailable: "danger",
  removed: "warning",
  suspended: "danger",
};

/** The badge of a Pool problem; the codes a Pool doesn't have read as a Disk's. */
const poolProblemLabels: Partial<Record<DiskProblemCode, string>> = {
  "pool-in-use-elsewhere": "In use elsewhere",
  "export-failed": "Export failed",
  locked: "Locked",
  "unsupported-layout": "Unsupported layout",
  failed: "Failed",
};

const poolProblemTones: Partial<Record<DiskProblemCode, BadgeTone>> = {
  "export-failed": "warning",
  "pool-degraded": "warning",
  "pool-incomplete": "warning",
  locked: "info",
};

export const scanTitles: Record<PoolScanKind, string> = { scrub: "Scrubbing", resilver: "Resilvering" };

/** Whether the Pool is imported now: a `degraded` Pool is imported with a Mirror member missing. */
export function isPoolImported(state: PoolState): boolean {
  return state !== "not-imported";
}

export interface PoolBadgeContent {
  label: string;
  tone: BadgeTone;
}

const poolStateBadges: Record<PoolState, PoolBadgeContent> = {
  imported: { label: "Imported", tone: "success" },
  degraded: { label: "Degraded", tone: "warning" },
  "not-imported": { label: "Not imported", tone: "neutral" },
};

/** Why a write to a Pool open read-only is disabled (devices 0012). */
export const READ_ONLY_REASON = "The pool is open read-only";

/**
 * The Pool's state badge: Read-only while it is open read-only (its `stale-mirror-disk` stays meanwhile), else its
 * problem, else Resilvering, Degraded, Imported or Not imported.
 */
export function poolStateBadge(pool: Pick<PoolSummary, "problem" | "readOnly" | "scan" | "state">): PoolBadgeContent {
  if (pool.readOnly !== null) return { label: "Read-only", tone: "info" };
  if (pool.problem !== null) {
    const code = pool.problem.code;
    return { label: poolProblemLabels[code] ?? problemLabels[code], tone: poolProblemTones[code] ?? "danger" };
  }
  if (pool.scan?.kind === "resilver") return { label: "Resilvering", tone: "info" };
  return poolStateBadges[pool.state];
}

export interface PoolPlace {
  /** "Single", "Mirror". */
  layout: string;
  /** The words before the Disks: "Whole disk on", "Partition of", "Mirrored on", "on". */
  words: string;
  disks: { id: string; label: string }[];
}

/** Where the Pool is: its Layout and its Disks, as the header and the Details read them. */
export function poolPlace(pool: Pick<PoolSummary, "layout" | "members">): PoolPlace {
  const disks = pool.members.flatMap((member) =>
    member.diskId === null ? [] : [{ id: member.diskId, label: member.diskLabel ?? member.diskId }],
  );
  const layout = layoutLabels[pool.layout];
  if (pool.layout === "mirror") return { layout, words: disks.length >= 2 ? "Mirrored on" : "on", disks };
  const whole = pool.members[0]?.wholeDisk;
  return { layout, words: whole === true ? "Whole disk on" : whole === false ? "Partition of" : "on", disks };
}

/** "Single · Whole disk on Backup A", "Mirror · Mirrored on Backup A and Backup B". */
export function poolLayoutLine(pool: Pick<PoolSummary, "layout" | "members">): string {
  const place = poolPlace(pool);
  if (place.disks.length === 0) return place.layout;
  return `${place.layout} · ${place.words} ${place.disks.map((disk) => disk.label).join(" and ")}`;
}

const scanNames: Record<PoolScanKind, string> = { scrub: "scrub", resilver: "resilver" };

/** "Last scrub 3 Dec 2026, 02:00, 6 h 12 min: no errors, 0 B repaired"; "Last scrub … was stopped" when canceled. */
export function lastScanLine(scan: PoolScan): string {
  const start = `Last ${scanNames[scan.kind]} ${formatTime(scan.startedAt)}`;
  if (scan.state === "canceled") return `${start}: stopped at ${Math.round(scan.progress * 100)}%`;
  const errors = scan.errors === 0 ? "no errors" : scan.errors === 1 ? "1 error" : `${scan.errors} errors`;
  return `${start}, ${formatDuration(scan.startedAt, scan.finishedAt)}: ${errors}, ${formatSize(scan.bytesRepaired)} repaired`;
}

/** "No damaged files", "1 file is damaged", "2 files are damaged". */
export function damagedFilesLine(count: number): string {
  if (count === 0) return "No damaged files";
  return count === 1 ? "1 file is damaged" : `${count} files are damaged`;
}
