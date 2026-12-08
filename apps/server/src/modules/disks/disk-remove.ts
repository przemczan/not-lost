import type { DiskRemoveBlock, DiskRemoveView } from "@notlost/contracts";
import {
  getDisk,
  listSyncJobs,
  planDiskRemoval,
  type DiskRemoval,
  type DiskRow,
  type KeptMirror,
  type PoolMemberRow,
  type PoolRow,
} from "@notlost/core";
import type { DevicesCore } from "./devices-core.ts";
import { isPoolReadOnly } from "./disk-state.ts";
import { toDiskError } from "./errors.ts";
import { MIRROR_DISK_HOLDER } from "./mirror-disk.ts";
import { DiskRemoveError } from "./types.ts";

/** Why a remove is refused (devices 0013), as the card says it. */
const diskRemoveRefusals: { readonly [Block in DiskRemoveBlock]: (view: DiskRemoveView) => string } = {
  "has-jobs": (view) => {
    const pools = view.poolsRemoved.filter((pool) => pool.jobCount > 0).map((pool) => pool.name);
    return `Delete or move the ${String(view.jobCount)} sync ${view.jobCount === 1 ? "job" : "jobs"} of ${pools.join(" and ")} first.`;
  },
  "run-active": () => "A sync run is queued or running on a pool on this disk.",
  "scrub-running": () => "A scrub is checking a pool on this disk. Stop it first.",
  resilvering: () => "A pool on this disk is copying data back onto a returned disk. Wait until it is done.",
  "read-only": () => "A pool on this disk is open read-only. Close it first.",
  "last-good-side": () => "This disk holds the only up-to-date side of a mirrored pool, so the pool would have no disk to wake from.",
  "side-unknown": (view) =>
    `Wake ${view.poolsKept
      .filter((pool) => pool.sideUnknown)
      .map((pool) => pool.name)
      .join(" and ")} once first, so NotLost knows its side on this disk.`,
  busy: () => "A mirror disk is being added or replaced on a pool on this disk. Finish or leave it first.",
};

/**
 * What the Remove disk card and its dialog show (devices 0013): the Pools that go with their sync jobs, the Mirrors that
 * stay, and the first refusal in the order a remove checks them.
 */
export function diskRemoveView(core: DevicesCore, disk: Pick<DiskRow, "id">): DiskRemoveView {
  return viewOf(core, planDiskRemoval(core.db, disk.id));
}

function viewOf(core: DevicesCore, plan: DiskRemoval): DiskRemoveView {
  const poolsRemoved = plan.poolsRemoved.map((pool) => ({
    id: pool.id,
    name: pool.name,
    jobCount: listSyncJobs(core.db, { poolId: pool.id }).length,
  }));
  const view = {
    poolsRemoved,
    poolsKept: plan.poolsKept.map(({ pool, sides }) => ({ id: pool.id, name: pool.name, sideUnknown: sides.some(isSideUnknown) })),
    jobCount: poolsRemoved.reduce((total, pool) => total + pool.jobCount, 0),
  };
  return {
    blocked: firstBlock(core, view.jobCount, [...plan.poolsRemoved, ...plan.poolsKept.map(({ pool }) => pool)], plan.poolsKept),
    ...view,
  };
}

/** A member Add disk couldn't link again, as it has no vdev GUID yet: a migrated Pool that never woke. */
function isSideUnknown(member: PoolMemberRow): boolean {
  return member.vdevGuid === null;
}

function firstBlock(core: DevicesCore, jobCount: number, pools: readonly PoolRow[], kept: readonly KeptMirror[]): DiskRemoveBlock | null {
  const { leases, scans, presence } = core;
  if (jobCount > 0) return "has-jobs";
  if (pools.some((pool) => leases.holders(pool.id, "run").length > 0)) return "run-active";
  if (pools.some((pool) => scans.get(pool.id)?.kind === "scrub")) return "scrub-running";
  if (pools.some((pool) => scans.get(pool.id)?.kind === "resilver")) return "resilvering";
  if (pools.some((pool) => isPoolReadOnly(pool, presence.snapshot))) return "read-only";
  if (kept.some(({ otherSides }) => otherSides.every((side) => side.missingSince !== null))) return "last-good-side";
  if (kept.some(({ sides }) => sides.some(isSideUnknown))) return "side-unknown";
  if (pools.some((pool) => leases.holders(pool.id, "hand").includes(MIRROR_DISK_HOLDER))) return "busy";
  return null;
}

/** The Disk to remove; `not-found` when NotLost has no such Disk. */
export function requireDiskToRemove(core: DevicesCore, diskId: string): DiskRow {
  const disk = getDisk(core.db, diskId);
  if (disk === undefined) throw new DiskRemoveError("not-found", "No such disk.");
  return disk;
}

/** The remove's first refusal, if any (devices 0013); else what it will do. */
export function checkDiskRemove(core: DevicesCore, disk: Pick<DiskRow, "id">): DiskRemoveView {
  const view = diskRemoveView(core, disk);
  if (view.blocked === null) return view;
  throw new DiskRemoveError(view.blocked, diskRemoveRefusals[view.blocked](view));
}

/**
 * The `disk-remove` entry (devices 0013): the Disk as its subject, and a detail with its label and fingerprint, the
 * Pools removed and the Mirrors kept degraded, read before its rows go.
 */
export class DiskRemoveAudit {
  readonly #core: DevicesCore;
  readonly #disk: DiskRow;
  readonly #what: string;
  readonly #pools: string;

  constructor(core: DevicesCore, disk: DiskRow, view: DiskRemoveView) {
    this.#core = core;
    this.#disk = disk;
    this.#what = `disk ${disk.label} (${disk.usbVendor}:${disk.usbProduct}:${disk.usbSerial})`;
    const removed = view.poolsRemoved.length === 0 ? "" : ` Pools removed: ${view.poolsRemoved.map((pool) => pool.name).join(", ")}.`;
    const kept = view.poolsKept.length === 0 ? "" : ` Mirrors kept degraded: ${view.poolsKept.map((pool) => pool.name).join(", ")}.`;
    this.#pools = `${removed}${kept}`;
  }

  record(outcome: { readonly ok: true; readonly note?: string } | { readonly ok: false; readonly message: string }): void {
    const detail = outcome.ok
      ? `Removed ${this.#what}; its data stays on the disk.${this.#pools}${outcome.note === undefined ? "" : ` ${outcome.note}`}`
      : `Removing ${this.#what} failed: ${outcome.message}${this.#pools}`;
    this.#core.audit.record({
      action: "disk-remove",
      disk: { id: this.#disk.id, name: this.#disk.label },
      result: outcome.ok ? "succeeded" : "failed",
      detail,
    });
  }
}

/** A failure on the way to the Disk's sleep, as the route answers it: `helper-unavailable`, else `export-failed`. */
export function toDiskRemoveError(error: unknown): DiskRemoveError {
  if (error instanceof DiskRemoveError) return error;
  const failure = toDiskError(error);
  const options = { cause: error };
  if (failure.code === "helper-unavailable") return new DiskRemoveError("helper-unavailable", failure.message, options);
  return new DiskRemoveError("export-failed", failure.message, options);
}
