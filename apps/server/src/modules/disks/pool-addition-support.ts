import {
  poolAdditionErrorCodeSchema,
  type PoolAddition,
  type PoolAdditionBlock,
  type PoolAdditionErrorCode,
  type PoolAdditionExportedPool,
  type PoolAdditionSpace,
} from "@notlost/contracts";
import type { DiskRow, PoolAdditionRow } from "@notlost/core";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { formatBytes } from "../datasets/bytes.ts";
import type { DevicesCore } from "./devices-core.ts";
import { commandRan } from "./errors.ts";
import { findDisk, type UsbDevice } from "./recognition.ts";
import { DiskError, PoolAdditionError } from "./types.ts";

/** Why Add a pool can't start, as the Space step says it (platform 0017). */
export const blockMessages: { readonly [Block in PoolAdditionBlock]: string } = {
  "not-found": "The disk isn't plugged in.",
  "wrong-table": "The disk has no GPT partition table, so a new pool can't be added to it.",
  "whole-disk-pool": "A pool fills the whole disk.",
  "no-space": "The disk has no free space or empty partition for a new pool.",
  "run-active": "A sync run is queued or running on a pool on this disk.",
  browsing: "Someone is browsing a pool on this disk.",
  "scrub-running": "A scrub is checking a pool on this disk. Stop it first.",
  resilvering: "A pool on this disk is copying data onto a disk. Wait until it is done.",
  "read-only": "A pool on this disk is open read-only. Close it first.",
  busy: "Another change is under way on this disk. Wait until it is done.",
};

export const blockError = (block: PoolAdditionBlock): PoolAdditionError => new PoolAdditionError(block, blockMessages[block]);

/** The helper's refusals Add a pool answers with the same code (platform 0016, 0017). */
const refusalReasons = [
  "not-stored",
  "target-in-use",
  "target-system",
  "wrong-table",
  "whole-disk-pool",
  "space-not-free",
  "space-too-small",
  "partition-not-free",
  "name-taken",
  "folder-not-empty",
  "confirmation-required",
  "confirmation-mismatch",
  "confirmation-expired",
  "confirmation-stale",
] as const satisfies readonly PoolAdditionErrorCode[];

/** A host failure of one of the Add's steps. */
export type StepFailureCode = "export-failed" | "partition-failed" | "clear-failed" | "create-failed";

/**
 * Everything a request or a step throws, as a `PoolAdditionError`: the helper's refusals by their reason, a helper
 * that can't be reached, and anything else as `failed` says; with no `failed`, anything else is thrown as it is (500).
 */
export function toPoolAdditionError(error: unknown, failed?: StepFailureCode): unknown {
  if (error instanceof PoolAdditionError) return error;
  const options = { cause: error };
  if (error instanceof HelperUnavailable || (error instanceof DiskError && error.code === "helper-unavailable")) {
    return new PoolAdditionError("helper-unavailable", "The helper cannot be reached.", options);
  }
  if (failed !== undefined && (commandRan(error) || (error instanceof DiskError && error.code === "export-failed"))) {
    return new PoolAdditionError(failed, error.message, options);
  }
  if (error instanceof HelperError) {
    const reason = refusalReasons.find((candidate) => candidate === error.reason);
    if (error.code === "NotAllowed" && reason !== undefined) return new PoolAdditionError(reason, error.message, options);
    if (error.code === "NotFound") return new PoolAdditionError("not-found", error.message, options);
  }
  if (failed === undefined) return error;
  return new PoolAdditionError(failed, error instanceof Error ? error.message : String(error), options);
}

/** A step's failure, always a `PoolAdditionError`. */
export function stepFailure(error: unknown, failed: StepFailureCode): PoolAdditionError {
  const failure = toPoolAdditionError(error, failed);
  return failure instanceof PoolAdditionError ? failure : new PoolAdditionError(failed, String(failure));
}

/**
 * Wakes the Disk's power only (platform 0017): binds it if it isn't, and waits until the host lists its block devices,
 * up to the wake limit. Never imports its Pools. Answers the USB disk and whether this bound it, or null when it isn't
 * plugged in.
 */
export async function wakePower(core: DevicesCore, disk: DiskRow): Promise<{ device: UsbDevice; poweredOn: boolean } | null> {
  const { helper, mutate, clock, timings, delay } = core.env;
  const listed = async (): Promise<UsbDevice | null> => {
    const found = findDisk(disk, (await helper.call("usb.list", {})).devices);
    return found.kind === "found" ? found.device : null;
  };
  const device = await listed();
  if (device === null) return null;
  if (!device.bound) await mutate(() => helper.call("usb.bind", { busId: device.busId }));
  const startedAt = clock().getTime();
  for (;;) {
    const ready = await listed();
    if (ready === null) return null;
    if (ready.bound && ready.blockDevices.length > 0) return { device: ready, poweredOn: !device.bound };
    const waited = clock().getTime() - startedAt;
    if (waited >= timings.wakeLimitMs) throw new PoolAdditionError("not-found", "The disk didn't come up after it was powered on.");
    await delay(Math.min(timings.wakePollMs, timings.wakeLimitMs - waited));
  }
}

export const MiB = 1024 * 1024;
export const MIN_POOL_BYTES = 64 * MiB;

/** "free space at 1 TB, 500 GB" or "Partition 3", as the `pool-add` entry names the space. */
export function spaceText(space: PoolAdditionSpace, partition: number | null): string {
  if (space.kind !== "free-space") return `Partition ${String(space.number)}`;
  const size = space.sizeBytes === "rest" ? "the rest of it" : formatBytes(space.sizeBytes);
  const written = partition === null ? "" : ` (Partition ${String(partition)})`;
  return `free space at ${formatBytes(space.startBytes)}, ${size}${written}`;
}

/** "Pools exported: photos (GUID 1) imported again, music (GUID 2) not imported again: …", for the `pool-add` entry. */
export function exportedText(pools: readonly PoolAdditionExportedPool[]): string {
  if (pools.length === 0) return "No pool was exported.";
  const each = pools.map((pool) => {
    const what = `${pool.name} (GUID ${pool.guid})`;
    if (pool.reimported === true) return `${what} imported again`;
    if (pool.reimported === false) return `${what} not imported again: ${pool.message ?? "the import failed."}`;
    return `${what} not imported yet`;
  });
  return `Pools exported: ${each.join(", ")}.`;
}

/** The addition as the API shows it. */
export function toPoolAddition(row: PoolAdditionRow, disk: Pick<DiskRow, "label"> | undefined): PoolAddition {
  return {
    id: row.id,
    diskId: row.diskId,
    diskLabel: disk?.label ?? "",
    step: row.step,
    poolName: row.poolName,
    space: row.space,
    exportedPools: row.exportedPools.map((pool) => ({ ...pool })),
    poolId: row.poolId,
    error: row.errorCode === null ? null : { code: errorCodeOf(row.errorCode), message: row.errorMessage ?? "" },
    startedAt: row.startedAt,
    updatedAt: row.updatedAt,
  };
}

/** A stored error code; one this server no longer knows reads as `interrupted`. */
function errorCodeOf(code: string): PoolAdditionErrorCode {
  const known = poolAdditionErrorCodeSchema.safeParse(code);
  return known.success ? known.data : "interrupted";
}
