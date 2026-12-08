import type { PoolDevice } from "@notlost/contracts";
import {
  CommandFailed,
  DiskPreparationFailed,
  MIB,
  MIN_POOL_PARTITION_BYTES,
  ZfsOperationFailed,
  partitionDeviceName,
  type ImportedPool,
} from "@notlost/host";
import type { HelperContext } from "../context.ts";
import { invalidArguments, notAllowed, notFound } from "../failure.ts";
import { partitionSpaceProblem } from "../guards/poolSpaces.ts";
import { poolFolder } from "../guards/properties.ts";
import { usbLockKey } from "../locks.ts";
import type { Handlers } from "../types.ts";
import { journalConfirmed, journalConfirmedError, type PartitionClearJournalLine } from "./confirmation.ts";
import { partitionClearSteps, partitionClearTarget } from "./poolAdditionSteps.ts";

type PoolAdditionOperationName = "disk.readPoolSpaces" | "disk.addPartition" | "partition.clearDestroyedPool";

const PARTUUID_PREFIX = "/dev/disk/by-partuuid/";

/** A host command that ran and failed: its message is the answer (`ok: false`), which the server audits. */
const commandFailed = (error: unknown): error is Error =>
  error instanceof DiskPreparationFailed || error instanceof ZfsOperationFailed || error instanceof CommandFailed;

/**
 * Add a pool to a stored Disk (platform 0017): read what each space holds, write one Partition into free space, clear
 * a destroyed pool's label after a typed confirmation; `pool.create` with `storedDisk` then makes the pool
 * (`createPoolOnStoredDisk`). Each write runs under the Disk's lock (`usb:<busId>`) and the guard "a stored Disk to add
 * a pool to" just before its host command, none of which is ever forced.
 */
export function poolAdditionHandlers(context: HelperContext): Handlers<PoolAdditionOperationName> {
  const { ports, diskTargets, confirmations, locks, logger } = context;
  const { diskPreparation, fileSystem } = ports;

  return {
    // Reads only, so no lock, and a Disk whose pools are imported is read too.
    "disk.readPoolSpaces": async ({ busId }) => {
      const target = await diskTargets.storedDiskForRead(busId);
      const layout = await diskPreparation.readLayout(target.disk);
      return { layout, ...(await diskTargets.poolSpaces(target, layout)) };
    },

    // The port checks the space again and reads the table back; its failure is an error (`CommandFailed`).
    "disk.addPartition": async ({ busId, startBytes, sizeBytes }) =>
      locks.run(usbLockKey(busId), async () => {
        const { disk, layout } = await diskTargets.storedDiskToAddPoolTo(busId);
        const space = layout.freeSpaces.find((candidate) => candidate.startBytes === startBytes);
        if (space === undefined) {
          throw notAllowed(`${startBytes} bytes is not where a free space of USB device ${busId} starts.`, "space-not-free");
        }
        if (sizeBytes !== "rest") {
          if (sizeBytes % MIB !== 0 || sizeBytes < MIN_POOL_PARTITION_BYTES) {
            throw notAllowed(
              `A new partition must be a whole number of MiB of at least ${MIN_POOL_PARTITION_BYTES / MIB} MiB, not ${sizeBytes} bytes.`,
              "space-too-small",
            );
          }
          if (sizeBytes > space.sizeBytes) {
            throw notAllowed(`The free space at ${startBytes} bytes holds ${space.sizeBytes} bytes, not ${sizeBytes}.`, "space-not-free");
          }
        }
        const partition = await diskPreparation.addPartition(disk, { startBytes, sizeBytes, typeGuid: fileSystem.partitionType });
        return { partition };
      }),

    // Every check and the confirmation come before any host command; once one ran, its failure is the answer.
    "partition.clearDestroyedPool": async ({ busId, partition, confirmation }) => {
      const operation = "partition.clearDestroyedPool";
      let line: PartitionClearJournalLine = { operation, target: busId, partition, identity: undefined, confirmationId: confirmation?.id };
      try {
        const result = await locks.run(usbLockKey(busId), async () => {
          // The Disk's pools are exported by now: nothing on it may be in use.
          await diskTargets.storedDiskToAddPoolTo(busId);
          const checked = await partitionClearSteps.check(context, { target: busId, partition });
          const cleared = checked.oldPool;
          line = { ...line, identity: cleared.guid };
          const plan = await partitionClearSteps.dryRun(context, checked);
          confirmations.consume(confirmation?.id, {
            operation,
            target: partitionClearTarget(busId, partition),
            typed: confirmation?.typed ?? "",
            identityNow: partitionClearSteps.identity(checked, plan),
          });
          try {
            await fileSystem.clearDestroyedPoolLabels(`${PARTUUID_PREFIX}${checked.partition.uuid}`);
            // Only the label is cleared: anything still on the Partition is told, and the Partition isn't taken.
            const after = await diskPreparation.readLayout(checked.disk.disk);
            const device = partitionDeviceName(checked.disk.disk, partition);
            const left = [
              ...after.partitions.flatMap((candidate) =>
                candidate.number === partition && candidate.fileSystem !== null ? [candidate.fileSystem] : [],
              ),
              ...after.signatures.filter((signature) => signature.device === device).map((signature) => signature.type),
            ];
            if (left.length > 0) {
              return {
                ok: false,
                message: `Partition ${partition} still holds ${[...new Set(left)].join(", ")} after its label was cleared.`,
                cleared,
              };
            }
          } catch (error) {
            if (!commandFailed(error)) throw error;
            return { ok: false, message: error.message, cleared };
          }
          return { ok: true, message: null, cleared };
        });
        journalConfirmed(logger, line, result.ok ? "ok" : "failed");
        return result;
      } catch (error) {
        journalConfirmedError(logger, line, error);
        throw error;
      }
    },
  };
}

/**
 * `pool.create` with `storedDisk`: a Single pool on an empty Partition of a stored Disk (platform 0017), never the Whole
 * disk, under the Disk's lock and the guard "a stored Disk to add a pool to". The name is checked as in Prepare: free
 * on the host (`name-taken`) and its folder not occupied (`folder-not-empty`). Never `-f`. The caller checked the
 * name's shape.
 */
export async function createPoolOnStoredDisk(
  context: HelperContext,
  name: string,
  { busId, partition }: PoolDevice,
): Promise<{ pool: ImportedPool }> {
  const { ports, guard, diskTargets, datasetTargets, locks, mountpointRoots } = context;
  const { fileSystem } = ports;
  if (partition === "whole") throw invalidArguments("A pool on a stored Disk takes one of its partitions, never the Whole disk.");
  return locks.run(usbLockKey(busId), async () => {
    const target = await diskTargets.storedDiskToAddPoolTo(busId);
    const found = target.layout.partitions.find((candidate) => candidate.number === partition);
    if (found === undefined) throw notFound(`USB device ${busId} has no partition ${partition}.`);
    const space = await diskTargets.partitionSpace(target, target.layout, found);
    if (space.kind !== "empty-partition") {
      throw notAllowed(`Partition ${partition} of USB device ${busId} ${partitionSpaceProblem(space)}.`, "partition-not-free");
    }
    const [imported, importable] = await Promise.all([fileSystem.listImportedPools(), fileSystem.listImportablePools()]);
    if ([...imported, ...importable].some((pool) => pool.name === name)) {
      throw notAllowed(`A pool named ${name} is already on this host.`, "name-taken");
    }
    await datasetTargets.refuseOccupiedFolder(poolFolder(mountpointRoots, name));
    const pool = await fileSystem.createPool({ name, layout: "single", devices: [`${PARTUUID_PREFIX}${found.uuid}`] });
    guard.noteImported(pool.guid);
    return { pool };
  });
}
