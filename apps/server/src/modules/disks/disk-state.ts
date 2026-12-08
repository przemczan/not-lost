import {
  diskProblemCodeSchema,
  type DiskCandidate,
  type DiskDetail,
  type DiskProblem,
  type DiskProblemCode,
  type DiskProgress,
  type DiskRemoveView,
  type DiskState,
  type DiskSummary,
  type PoolMember,
  type PoolSummary,
  type PowerState,
  type RunningPoolScan,
} from "@notlost/contracts";
import type { DiskRow, PoolMemberRow, PoolRow, StoredHealth } from "@notlost/core";
import { deriveHealth } from "./health.ts";
import type { LeaseBook } from "./leases.ts";
import { importedPool, type ImportedPool, type PresenceSnapshot } from "./presence.ts";
import { findDisk, type FindResult } from "./recognition.ts";

export interface DiskStateInputs {
  readonly disk: DiskRow;
  /** The Pools on the Disk, as `PoolSummary` gives them; the first is the Disk's Pool. */
  readonly pools: readonly PoolSummary[];
  readonly snapshot: PresenceSnapshot | null;
  readonly helperAvailable: boolean;
  readonly progress: DiskProgress | null;
  /** The Disk's last SMART read; null until it is first read. */
  readonly health: StoredHealth | null;
}

export interface PoolInputs {
  readonly pool: PoolRow;
  /** Its members, each with the label of its Disk when the Disk is added, and whether that Disk is found now. */
  readonly members: readonly (PoolMemberRow & { readonly diskLabel: string | null; readonly diskFound: boolean })[];
  readonly snapshot: PresenceSnapshot | null;
  readonly leases: LeaseBook;
  /** The scan its last status read showed running. */
  readonly scan: RunningPoolScan | null;
}

export function findInSnapshot(disk: DiskRow, snapshot: PresenceSnapshot | null): FindResult {
  return snapshot === null ? { kind: "notFound" } : findDisk(disk, snapshot.devices);
}

export function isPoolImported(pool: Pick<PoolRow, "guid">, snapshot: PresenceSnapshot | null): boolean {
  return importedPool(snapshot, pool.guid) !== undefined;
}

/** Imported with `readonly=on`, as the host lists it (devices 0012): nothing may write to it. */
export function isPoolReadOnly(pool: Pick<PoolRow, "guid">, snapshot: PresenceSnapshot | null): boolean {
  return importedPool(snapshot, pool.guid)?.readOnly === true;
}

function storedProblem(row: Pick<DiskRow, "problemCode" | "problemMessage" | "problemAt">): DiskProblem | null {
  const parsed = diskProblemCodeSchema.safeParse(row.problemCode);
  if (!parsed.success || row.problemAt === null) return null;
  return { code: parsed.data, message: row.problemMessage ?? "", at: row.problemAt };
}

function derivedProblem(code: DiskProblemCode, message: string, at: string): DiskProblem {
  return { code, message, at };
}

function spaceOf(pool: PoolRow): PoolSummary["space"] {
  const { sizeBytes, allocatedBytes, spaceAt: at } = pool;
  return sizeBytes === null || allocatedBytes === null || at === null ? null : { sizeBytes, allocatedBytes, at };
}

/** A Pool as the API shows it (devices 0006): the live import state is never stored, only read from the snapshot. */
export function derivePool({ pool, members, snapshot, leases, scan }: PoolInputs): PoolSummary {
  const listing = importedPool(snapshot, pool.guid);
  const imported = listing !== undefined;
  return {
    id: pool.id,
    name: pool.name,
    guid: pool.guid,
    layout: pool.layout,
    members: members.map((member): PoolMember => ({
      diskId: member.diskId,
      diskLabel: member.diskLabel,
      partitionUuid: member.partitionUuid,
      partitionNumber: member.partitionNumber,
      wholeDisk: member.wholeDisk,
      vdevGuid: member.vdevGuid,
      missingSince: member.missingSince,
    })),
    state: listing === undefined ? "not-imported" : listing.health.toUpperCase() === "DEGRADED" ? "degraded" : "imported",
    problem: storedProblem(pool),
    space: spaceOf(pool),
    leases: leases.list(pool.id),
    // A status read about a Pool exported since is out of date.
    scan: imported ? scan : null,
    readOnly: listing?.readOnly === true ? { otherDiskFound: otherSideFound(listing, members) } : null,
  };
}

/** Whether the Disk of a Mirror's side the host lists as absent is found now (devices 0012). */
function otherSideFound(listing: ImportedPool, members: PoolInputs["members"]): boolean {
  const absent = new Set(listing.absentMembers);
  return members.some((member) => member.vdevGuid !== null && absent.has(member.vdevGuid) && member.diskFound);
}

function power(inputs: DiskStateInputs, found: FindResult, poolImported: boolean): PowerState {
  const { progress, snapshot } = inputs;
  if (progress !== null) return progress.kind === "waking" ? "waking" : "going-to-sleep";
  // Before the first pass reaches the helper nothing is known, and a disk is taken to sleep.
  if (snapshot === null) return "asleep";
  if (found.kind === "notFound") return "not-found";
  if (poolImported) return "awake";
  // Bound without a Pool imported: someone else's doing, so it stays awake and NotLost leaves it be (devices 0002).
  const bound = found.kind === "found" ? found.device.bound : found.candidates.some((candidate) => candidate.bound);
  return bound ? "awake" : "asleep";
}

/** A Disk's state: its power, and of its Pools what the Disk shows (devices 0006, 0007). */
export function deriveDiskState(inputs: DiskStateInputs, at: Date): DiskState {
  const { disk, pools, snapshot, helperAvailable, progress, health } = inputs;
  const found = findInSnapshot(disk, snapshot);
  const anyImported = pools.some((pool) => pool.state !== "not-imported");
  const powerState = power(inputs, found, anyImported);
  const poolImported = powerState !== "not-found" && snapshot !== null && anyImported;
  const now = at.toISOString();
  const candidates: DiskCandidate[] =
    found.kind === "ambiguous" && !poolImported
      ? found.candidates.map((device) => ({ busId: device.busId, model: device.model, sizeBytes: device.sizeBytes, serial: device.serial }))
      : [];
  // The Disk's own problem, else its Pools'. A degraded Mirror says so on both its Disks first, the missing one
  // included: only one copy of its data is left (devices 0007).
  const degraded = pools.find((pool) => pool.problem?.code === "pool-degraded")?.problem ?? null;
  let problem = degraded ?? storedProblem(disk) ?? pools.find((pool) => pool.problem !== null)?.problem ?? null;
  if (candidates.length > 0 && progress === null) {
    problem = derivedProblem("which-disk", "Several USB disks fit this disk. Pick the one that is it.", now);
  }
  if (!helperAvailable) problem = derivedProblem("helper-unavailable", "The helper cannot be reached.", now);
  return {
    diskId: disk.id,
    power: powerState,
    poolImported,
    progress,
    problem,
    leases: pools.flatMap((pool) => pool.leases),
    candidates,
    space: pools[0]?.space ?? null,
    health: health === null ? null : deriveHealth(health),
  };
}

export function toDetail(disk: DiskRow, pools: readonly PoolSummary[], state: DiskState, remove: DiskRemoveView): DiskDetail {
  const [pool] = pools;
  return {
    id: disk.id,
    label: disk.label,
    model: disk.usbModel,
    poolName: pool?.name ?? null,
    state,
    pools: [...pools],
    poolGuid: pool?.guid ?? null,
    usbVendor: disk.usbVendor,
    usbProduct: disk.usbProduct,
    usbSerial: disk.usbSerial,
    fingerprint: `${disk.usbVendor}:${disk.usbProduct}:${disk.usbSerial}`,
    usbPort: disk.usbPort,
    sizeBytes: disk.sizeBytes,
    sleepWhenIdle: disk.sleepWhenIdle,
    spinDownOnSleep: disk.spinDownOnSleep,
    lastWokenAt: disk.lastWokenAt,
    remove,
  };
}

export function toSummary(detail: DiskDetail): DiskSummary {
  return { id: detail.id, label: detail.label, model: detail.model, poolName: detail.poolName, state: detail.state, pools: detail.pools };
}
