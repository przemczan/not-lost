import {
  CommandFailed,
  DiskPreparationFailed,
  MIB,
  ZfsOperationFailed,
  fixedPartitionBytes,
  isEmptyLayout,
  newPartitionsProblem,
  newPoolNameProblem,
  usablePartitionBytes,
  type DeviceRef,
  type ImportedPool,
  type NewPartition,
} from "@notlost/host";
import type { ConfirmationIdentity } from "../confirmations.ts";
import type { HelperContext } from "../context.ts";
import { invalidArguments, notAllowed, notFound } from "../failure.ts";
import type { DiskTarget } from "../guards/diskTarget.ts";
import { poolFolder } from "../guards/properties.ts";
import { poolLockKey, usbLockKey } from "../locks.ts";
import type { Handlers } from "../types.ts";
import { journalConfirmed, journalConfirmedError, type ConfirmationArgument, type ConfirmedJournalLine } from "./confirmation.ts";
import { createPoolOnStoredDisk } from "./poolAddition.ts";
import { diskWipeSteps, poolDestroySteps, wipedDisk } from "./preparationSteps.ts";

type PreparationOperationName = "disk.readLayout" | "disk.wipe" | "disk.writePartitionTable" | "pool.create" | "pool.destroy";

const PARTUUID_PREFIX = "/dev/disk/by-partuuid/";

/** A host command that ran and failed: its message is the answer (`ok: false`), which the server audits. */
const commandFailed = (error: unknown): error is Error =>
  error instanceof DiskPreparationFailed || error instanceof ZfsOperationFailed || error instanceof CommandFailed;

/**
 * Prepare a disk (platform 0016): read a USB disk's layout, wipe it after a typed confirmation, then partition it and
 * make Single pools on it while it is being prepared, or destroy one again after a typed confirmation. Each step that
 * writes runs under the disk's lock (`usb:<busId>`), a pool's destroy under the pool's, and checks its target there.
 */
export function preparationHandlers(context: HelperContext): Handlers<PreparationOperationName> {
  const { ports, guard, diskTargets, datasetTargets, poolTargets, preparingDisks, locks, logger, mountpointRoots } = context;
  const { diskPreparation, fileSystem } = ports;

  /** Where `pool.create` makes the pool: a Partition without a signature, or the Whole disk with nothing on it. */
  async function poolDevice({ disk }: DiskTarget, busId: string, partition: number | "whole"): Promise<DeviceRef> {
    const layout = await diskPreparation.readLayout(disk);
    if (partition === "whole") {
      if (!isEmptyLayout(layout)) throw notAllowed(`USB device ${busId} has a partition table or a signature already.`, "target-in-use");
      return diskPreparation.wholeDiskRef(disk);
    }
    const found = layout.partitions.find((candidate) => candidate.number === partition);
    if (found === undefined) throw notFound(`USB device ${busId} has no partition ${partition}.`);
    const device = `${disk}${partition}`;
    if (found.fileSystem !== null || layout.signatures.some((signature) => signature.device === device)) {
      throw notAllowed(
        `Partition ${partition} of USB device ${busId} holds ${found.fileSystem ?? "a signature"} already.`,
        "target-in-use",
      );
    }
    return `${PARTUUID_PREFIX}${found.uuid}`;
  }

  /** Runs `work` holding each lock in turn; Busy, before `work`, when one is held. */
  function runLocked<Result>(keys: readonly string[], work: () => Promise<Result>): Promise<Result> {
    const [first, ...rest] = keys;
    return first === undefined ? work() : locks.run(first, () => runLocked(rest, work));
  }

  /**
   * Where a pool `pool.create` made has its labels: each member's Partition by its stable path. A Whole disk pool's are
   * on partition 1 of the table ZFS wrote; when the disk holds only that table (partition 1, and ZFS's own partition 9),
   * the disk is wiped after, back to the empty disk `pool.create` took.
   */
  async function poolLabels(pool: ImportedPool): Promise<{ refs: DeviceRef[]; wipe: string[] }> {
    const refs: DeviceRef[] = [];
    const wipe: string[] = [];
    for (const member of pool.members) {
      if (!member.wholeDisk) {
        if (member.partitionUuid !== null) refs.push(`${PARTUUID_PREFIX}${member.partitionUuid}`);
        continue;
      }
      const layout = await diskPreparation.readLayout(member.disk);
      const first = layout.partitions.find((partition) => partition.number === 1 && partition.fileSystem === "zfs_member");
      if (first === undefined) continue;
      refs.push(`${PARTUUID_PREFIX}${first.uuid}`);
      const zfsOnly = layout.partitions.every(
        (partition) => partition === first || (partition.number === 9 && partition.fileSystem === null),
      );
      if (zfsOnly) wipe.push(member.disk);
    }
    return { refs, wipe };
  }

  return {
    // Reads only, so no lock. A stored Disk is read whatever holds it; for any other disk, a pool its preparation
    // created doesn't make it in use.
    "disk.readLayout": async ({ busId }) => {
      const { device, disk } = await diskTargets.diskForRead(busId);
      const layout = await diskPreparation.readLayout(disk);
      return {
        layout,
        beingPrepared: preparingDisks.has(device),
        createdPools: preparingDisks.createdPools(device).map(({ name, guid }) => ({ name, guid })),
      };
    },

    // Every check and the confirmation come before any host command; once one ran, its failure is the answer.
    "disk.wipe": async ({ busId, confirmation }) => {
      let line: ConfirmedJournalLine = { operation: "disk.wipe", target: busId, identity: undefined, confirmationId: confirmation?.id };
      try {
        const result = await locks.run(usbLockKey(busId), async () => {
          const checked = await diskWipeSteps.check(context, { target: busId });
          line = { ...line, identity: checked.device.fingerprint };
          const plan = await diskWipeSteps.dryRun(context, checked);
          consume(context, "disk.wipe", busId, confirmation, diskWipeSteps.identity(checked, plan));
          const answer = { disk: wipedDisk(checked, plan), goes: plan.goes };
          try {
            // `wipefs` can miss ZFS's labels at the end of a partition, so `zpool labelclear` goes first.
            for (const partition of plan.layout.partitions) {
              if (partition.fileSystem === "zfs_member") await fileSystem.clearLabels(`${PARTUUID_PREFIX}${partition.uuid}`);
            }
            await diskPreparation.wipe(checked.disk);
          } catch (error) {
            if (!commandFailed(error)) throw error;
            return { ok: false, message: error.message, ...answer };
          }
          preparingDisks.markPrepared(checked.device);
          return { ok: true, message: null, ...answer };
        });
        journalConfirmed(logger, line, result.ok ? "ok" : "failed");
        return result;
      } catch (error) {
        journalConfirmedError(logger, line, error);
        throw error;
      }
    },

    "disk.writePartitionTable": async ({ busId, partitions }) => {
      const asked: NewPartition[] = partitions.map(({ sizeBytes }) => ({ sizeBytes, typeGuid: fileSystem.partitionType }));
      const problem = newPartitionsProblem(asked);
      if (problem !== null) throw invalidArguments(problem);
      return locks.run(usbLockKey(busId), async () => {
        const target = await diskTargets.diskBeingPrepared(busId);
        const layout = await diskPreparation.readLayout(target.disk);
        if (!isEmptyLayout(layout))
          throw notAllowed(`USB device ${busId} has a partition table already: wipe it again first.`, "target-in-use");
        const needed = fixedPartitionBytes(asked) + (asked.at(-1)?.sizeBytes === "rest" ? MIB : 0);
        const usable = usablePartitionBytes(layout.sizeBytes);
        if (needed > usable) throw invalidArguments(`The partitions need ${needed} bytes; the disk has room for ${usable}.`);
        const written = await diskPreparation.writePartitionTable(target.disk, asked);
        preparingDisks.noteWritten(target.device, await diskPreparation.readLayout(target.disk));
        return { partitions: written };
      });
    },

    // Single only; never `-f`. `/<name>` is where the pool's root dataset mounts, so a pool named `etc` can't hide /etc.
    // With `storedDisk`, on an empty Partition of a stored Disk instead (platform 0017).
    "pool.create": async ({ name, device, storedDisk }) => {
      const nameProblem = newPoolNameProblem(name);
      if (nameProblem !== null) throw invalidArguments(nameProblem);
      if (storedDisk === true) return createPoolOnStoredDisk(context, name, device);
      const { busId, partition } = device;
      return locks.run(usbLockKey(busId), async () => {
        const target = await diskTargets.diskBeingPrepared(busId);
        const ref = await poolDevice(target, busId, partition);
        const [imported, importable] = await Promise.all([fileSystem.listImportedPools(), fileSystem.listImportablePools()]);
        if ([...imported, ...importable].some((pool) => pool.name === name)) {
          throw notAllowed(`A pool named ${name} is already on this host.`, "name-taken");
        }
        await datasetTargets.refuseOccupiedFolder(poolFolder(mountpointRoots, name));
        const pool = await fileSystem.createPool({ name, layout: "single", devices: [ref] });
        guard.noteImported(pool.guid);
        preparingDisks.noteCreated(target.device, pool);
        preparingDisks.noteWritten(target.device, await diskPreparation.readLayout(target.disk));
        return { pool };
      });
    },

    "pool.destroy": async ({ pool, confirmation }) => {
      let line: ConfirmedJournalLine = { operation: "pool.destroy", target: pool, identity: undefined, confirmationId: confirmation?.id };
      try {
        // Its GUID names the lock; the checks run again under it.
        const { pool: found } = await poolTargets.poolTarget(pool);
        const result = await locks.run(poolLockKey(found.guid), async () => {
          const checked = await poolDestroySteps.check(context, { target: pool });
          const { guid } = checked.pool;
          line = { ...line, identity: guid };
          // A pool this preparation created is backed out: its disk's lock too, as its labels are cleared after it.
          const backOut = preparingDisks.isCreated(guid);
          const diskLocks = backOut ? checked.devices.map((device) => usbLockKey(device.busId)) : [];
          return runLocked(diskLocks, async () => {
            const plan = await poolDestroySteps.dryRun(context, checked);
            consume(context, "pool.destroy", pool, confirmation, poolDestroySteps.identity(checked, plan));
            // Read before the pool goes: its members' labels are what `pool.create` left on the disk.
            const left = backOut ? await poolLabels(checked.pool) : null;
            try {
              await fileSystem.destroyPool(pool);
            } catch (error) {
              if (!commandFailed(error)) throw error;
              return { ok: false, message: error.message, guid };
            }
            preparingDisks.forgetPool(guid);
            if (left !== null) {
              // `zpool destroy` leaves the labels, which `pool.create` would take for someone else's data.
              try {
                for (const ref of left.refs) await fileSystem.clearLabels(ref);
                for (const disk of left.wipe) await diskPreparation.wipe(disk);
              } catch (error) {
                if (!commandFailed(error)) throw error;
                return { ok: false, message: `Pool ${pool} is destroyed, but its labels could not be cleared: ${error.message}`, guid };
              }
            }
            return { ok: true, message: null, guid };
          });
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

/** Uses the confirmation up and checks it against the target as it is now; a missing or wrong one is refused. */
function consume(
  { confirmations }: HelperContext,
  operation: "disk.wipe" | "pool.destroy",
  target: string,
  confirmation: ConfirmationArgument | undefined,
  identityNow: ConfirmationIdentity,
): void {
  confirmations.consume(confirmation?.id, { operation, target, typed: confirmation?.typed ?? "", identityNow });
}
