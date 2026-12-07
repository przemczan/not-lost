import {
  type DiskCandidate,
  type DiskDetail,
  type DiskProblem,
  type DiskProblemCode,
  type DiskProgress,
  type DiskState,
  type DiskSummary,
  type PowerState,
  diskProblemCodeSchema,
} from "@notlost/contracts";
import type { DiskRow, StoredHealth } from "@notlost/core";
import { deriveHealth } from "./health.ts";
import type { LeaseBook } from "./leases.ts";
import type { PresenceSnapshot } from "./presence.ts";
import { findDisk, type FindResult } from "./recognition.ts";

export interface StateInputs {
  readonly disk: DiskRow;
  readonly snapshot: PresenceSnapshot | null;
  readonly helperAvailable: boolean;
  readonly progress: DiskProgress | null;
  readonly leases: LeaseBook;
  /** The disk's last SMART read; null until it is first read. */
  readonly health: StoredHealth | null;
}

export function findInSnapshot(disk: DiskRow, snapshot: PresenceSnapshot | null): FindResult {
  return snapshot === null ? { kind: "notFound" } : findDisk(disk, snapshot.devices);
}

export function isPoolImported(disk: DiskRow, snapshot: PresenceSnapshot | null): boolean {
  return disk.poolGuid !== null && (snapshot?.imported.some((pool) => pool.guid === disk.poolGuid) ?? false);
}

function power(inputs: StateInputs, found: FindResult): { power: PowerState; poolImported: boolean } {
  const { progress, disk, snapshot } = inputs;
  const poolImported = isPoolImported(disk, snapshot);
  if (progress !== null) return { power: progress.kind === "waking" ? "waking" : "going-to-sleep", poolImported };
  // Before the first pass reaches the helper nothing is known, and a disk is taken to sleep.
  if (snapshot === null) return { power: "asleep", poolImported: false };
  if (found.kind === "notFound") return { power: "not-found", poolImported: false };
  if (poolImported) return { power: "awake", poolImported: true };
  // Bound without its pool imported: someone else's doing, so it stays awake and NotLost leaves it be (devices 0002).
  const bound = found.kind === "found" ? found.device.bound : found.candidates.some((candidate) => candidate.bound);
  return { power: bound ? "awake" : "asleep", poolImported: false };
}

function storedProblem(disk: DiskRow): DiskProblem | null {
  const parsed = diskProblemCodeSchema.safeParse(disk.problemCode);
  if (!parsed.success || disk.problemAt === null) return null;
  return { code: parsed.data, message: disk.problemMessage ?? "", at: disk.problemAt };
}

function derivedProblem(code: DiskProblemCode, message: string, at: string): DiskProblem {
  return { code, message, at };
}

function spaceOf(disk: DiskRow): DiskState["space"] {
  const { poolSizeBytes: sizeBytes, poolAllocatedBytes: allocatedBytes, spaceAt: at } = disk;
  return sizeBytes === null || allocatedBytes === null || at === null ? null : { sizeBytes, allocatedBytes, at };
}

export function deriveState(inputs: StateInputs, at: Date): DiskState {
  const { disk, snapshot, helperAvailable, progress, leases, health } = inputs;
  const found = findInSnapshot(disk, snapshot);
  const { power: powerState, poolImported } = power(inputs, found);
  const now = at.toISOString();
  const candidates: DiskCandidate[] =
    found.kind === "ambiguous" && !poolImported
      ? found.candidates.map((device) => ({ busId: device.busId, model: device.model, sizeBytes: device.sizeBytes, serial: device.serial }))
      : [];
  let problem = storedProblem(disk);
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
    leases: leases.list(disk.id),
    candidates,
    space: spaceOf(disk),
    health: health === null ? null : deriveHealth(health),
  };
}

export function toDetail(disk: DiskRow, state: DiskState): DiskDetail {
  return {
    id: disk.id,
    label: disk.label,
    model: disk.usbModel,
    poolName: disk.poolName,
    state,
    poolGuid: disk.poolGuid,
    usbVendor: disk.usbVendor,
    usbProduct: disk.usbProduct,
    usbSerial: disk.usbSerial,
    fingerprint: `${disk.usbVendor}:${disk.usbProduct}:${disk.usbSerial}`,
    usbPort: disk.usbPort,
    sizeBytes: disk.sizeBytes,
    sleepWhenIdle: disk.sleepWhenIdle,
    spinDownOnSleep: disk.spinDownOnSleep,
    lastWokenAt: disk.lastWokenAt,
  };
}

export function toSummary(detail: DiskDetail): DiskSummary {
  return { id: detail.id, label: detail.label, model: detail.model, poolName: detail.poolName, state: detail.state };
}
