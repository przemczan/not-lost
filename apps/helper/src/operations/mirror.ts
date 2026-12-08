import { CommandFailed, DiskPreparationFailed, ZfsOperationFailed } from "@notlost/host";
import type { HelperContext } from "../context.ts";
import { HelperFailure } from "../failure.ts";
import { poolLockKey, usbLockKey } from "../locks.ts";
import type { Handlers } from "../types.ts";
import { journalConfirmed, journalConfirmedError, type AttachJournalLine, type MirrorJournalLine } from "./confirmation.ts";
import { checkMirrorChange, mirrorReplaceSteps, type CheckedMirror } from "./mirrorSteps.ts";

type MirrorOperationName = "pool.attachMirrorDisk" | "pool.replaceMirrorDisk";

/** A host command that ran and failed. */
const commandFailed = (error: unknown): error is Error =>
  error instanceof DiskPreparationFailed || error instanceof ZfsOperationFailed || error instanceof CommandFailed;

/**
 * Add or replace a mirror disk (devices spec): `zpool attach` of a Whole disk being prepared to a Single pool's only
 * leaf, or `zpool replace` of a two-way Mirror's side with one after a typed confirmation. Each runs under the pool's
 * lock (`pool:<guid>`) and the new disk's (`usb:<busId>`), and checks its target there; never `-f`.
 */
export function mirrorHandlers(context: HelperContext): Handlers<MirrorOperationName> {
  const { ports, poolTargets, preparingDisks, confirmations, locks, logger } = context;
  const { diskPreparation, fileSystem } = ports;

  /** Runs `work` under the pool's lock, its GUID found first, then the disk's; `Busy` when either is held. */
  async function runLocked<Result>(pool: string, busId: string, work: () => Promise<Result>): Promise<Result> {
    const { pool: found } = await poolTargets.poolTarget(pool);
    return locks.run(poolLockKey(found.guid), () => locks.run(usbLockKey(busId), work));
  }

  /** Records the ZFS labels the command wrote on the new disk, so its preparation's next check doesn't take them for data. */
  async function noteWritten({ newDisk }: CheckedMirror): Promise<void> {
    preparingDisks.noteWritten(newDisk.device, await diskPreparation.readLayout(newDisk.disk));
  }

  return {
    // A host failure is an error (`CommandFailed`, the host's message): nothing is confirmed, so nothing is audited.
    "pool.attachMirrorDisk": async ({ pool, member, device: { busId } }) => {
      let line: AttachJournalLine = { operation: "pool.attachMirrorDisk", pool, guid: undefined, member, busId };
      try {
        const result = await runLocked(pool, busId, async () => {
          const checked = await checkMirrorChange(context, "attach", { target: pool, member, busId });
          line = { ...line, guid: checked.pool.pool.guid };
          const ref = await diskPreparation.wholeDiskRef(checked.newDisk.disk);
          let attached: { readonly vdevGuid: string };
          try {
            attached = await fileSystem.attachMirrorDevice(pool, member, ref);
          } catch (error) {
            if (!commandFailed(error)) throw error;
            throw new HelperFailure("CommandFailed", error.message, { cause: error });
          }
          await noteWritten(checked);
          return { vdevGuid: attached.vdevGuid };
        });
        journalConfirmed(logger, line, "ok");
        return result;
      } catch (error) {
        journalConfirmedError(logger, line, error);
        throw error;
      }
    },

    // Every check and the confirmation come before the command; once it ran, its failure is the answer.
    "pool.replaceMirrorDisk": async ({ pool, member, device: { busId }, confirmation }) => {
      const operation = "pool.replaceMirrorDisk";
      let line: MirrorJournalLine = { operation, target: pool, identity: undefined, member, busId, confirmationId: confirmation?.id };
      try {
        const result = await runLocked(pool, busId, async () => {
          const checked = await mirrorReplaceSteps.check(context, { target: pool, member, busId });
          line = { ...line, identity: checked.pool.pool.guid };
          const ref = await diskPreparation.wholeDiskRef(checked.newDisk.disk);
          confirmations.consume(confirmation?.id, {
            operation,
            target: pool,
            typed: confirmation?.typed ?? "",
            identityNow: mirrorReplaceSteps.identity(checked, null),
          });
          let replaced: { readonly vdevGuid: string };
          try {
            replaced = await fileSystem.replaceMirrorDevice(pool, member, ref);
          } catch (error) {
            if (!commandFailed(error)) throw error;
            return { ok: false, message: error.message, vdevGuid: null };
          }
          await noteWritten(checked);
          return { ok: true, message: null, vdevGuid: replaced.vdevGuid };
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
