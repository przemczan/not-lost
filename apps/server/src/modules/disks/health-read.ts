import type { DiskRow, StoredHealth } from "@notlost/core";
import { toDiskError } from "./errors.ts";
import type { OperationEnv } from "./operations.ts";
import { findDisk } from "./recognition.ts";

/**
 * Reads a disk's SMART data (devices 0005), only when the disk is bound with its pool imported, so it never wakes a
 * disk. Returns what to save, or null when the disk is not awake (nothing to save). A read that throws or gives no
 * SMART data is `unknown` with a plain reason: it never fails its caller. Run it on the disk's operation queue, so it
 * never races a wake or a sleep.
 */
export async function performHealthRead(env: OperationEnv, disk: DiskRow): Promise<StoredHealth | null> {
  const { helper } = env;
  let busId: string;
  try {
    const [{ devices }, { pools }] = await Promise.all([helper.call("usb.list", {}), helper.call("zpool.listImported", {})]);
    if (disk.poolGuid === null || !pools.some((pool) => pool.guid === disk.poolGuid)) return null;
    const found = findDisk(disk, devices);
    if (found.kind !== "found" || !found.device.bound) return null;
    busId = found.busId;
  } catch {
    // Whether the disk is awake is not known: better no read than one that could wake it.
    return null;
  }
  try {
    const reading = await helper.call("disk.readHealth", { busId });
    const readAt = env.clock().toISOString();
    return reading.kind === "report"
      ? { report: reading.report, unavailableReason: null, readAt }
      : { report: null, unavailableReason: reading.reason, readAt };
  } catch (error) {
    const unavailableReason = `NotLost could not read the disk's health: ${toDiskError(error).message}`;
    return { report: null, unavailableReason, readAt: env.clock().toISOString() };
  }
}
