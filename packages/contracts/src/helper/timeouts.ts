import { helperOperations, type HelperOperationName } from "./operations.ts";

export const DEFAULT_UNARY_TIMEOUT_MS = 60_000;
export const SLOW_UNARY_TIMEOUT_MS = 5 * 60_000;

const SLOW_OPERATIONS: ReadonlySet<HelperOperationName> = new Set<HelperOperationName>([
  "pool.import",
  "pool.importForce",
  "pool.importReadOnly",
  "pool.export",
  "zfs.destroySnapshots",
  "dataset.destroy",
  "zvol.destroy",
  "confirmation.issue",
  "disk.wipe",
  "disk.readPoolSpaces",
  "disk.addPartition",
  "partition.clearDestroyedPool",
  "pool.create",
  "pool.destroy",
  "pool.attachMirrorDisk",
  "pool.replaceMirrorDisk",
]);

/**
 * How long the helper lets a handler run before it aborts the call and answers `TimedOut`. Only unary operations
 * have one: runs are owned by the helper and `files.*` streams have their own idle timeout. Clients wait longer
 * than this, so they hear the helper's `TimedOut` instead of giving up first.
 */
export function operationTimeoutMs(name: HelperOperationName): number | null {
  if (helperOperations[name].kind !== "unary") return null;
  return SLOW_OPERATIONS.has(name) ? SLOW_UNARY_TIMEOUT_MS : DEFAULT_UNARY_TIMEOUT_MS;
}
