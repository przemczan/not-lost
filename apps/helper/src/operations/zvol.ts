import { CommandFailed, ZfsOperationFailed } from "@notlost/host";
import type { HelperContext } from "../context.ts";
import { invalidArguments, notAllowed } from "../failure.ts";
import { parentOf, requireFilesystemParent } from "../guards/datasetTarget.ts";
import { poolLockKey } from "../locks.ts";
import { poolOfDataset } from "../targets.ts";
import type { Handlers } from "../types.ts";
import {
  checkResize,
  journalConfirmed,
  journalConfirmedError,
  requireZvolSize,
  resizeIdentity,
  runConfirmedDestroy,
  zvolDestroySteps,
  type ConfirmedJournalLine,
} from "./confirmation.ts";

type ZvolOperationName = "zvol.create" | "zvol.resize" | "zvol.destroy";

/** The zvol operations (devices 0010), each under its pool's lock. */
export function zvolHandlers(context: HelperContext): Handlers<ZvolOperationName> {
  const { ports, guard, locks, confirmations, logger } = context;
  const { fileSystem } = ports;

  return {
    // Not a destructive target: no Busy while the pool is used, and no confirmation. A zvol mounts nowhere, so there
    // is no folder to check.
    "zvol.create": async ({ zvol, sizeBytes, sparse }) => {
      if (parentOf(zvol) === null) throw invalidArguments(`${zvol} is a pool's name: a new zvol goes inside a pool.`);
      requireZvolSize(sizeBytes);
      const pool = await guard.writableImportedPool(poolOfDataset(zvol));
      await locks.run(poolLockKey(pool.guid), async () => {
        const datasets = await fileSystem.listDatasets(pool.name);
        if (datasets.some((candidate) => candidate.name === zvol)) throw notAllowed(`${zvol} already exists.`, "name-taken");
        requireFilesystemParent(datasets, zvol);
        await fileSystem.createZvol(zvol, sizeBytes, { sparse });
      });
      return {};
    },

    // A grow needs no confirmation (one sent is ignored); a shrink, which loses the data past the new size, needs one
    // and is journalled as confirmed. Once `zfs set volsize` ran its failure is an answer (`ok: false`), so the server
    // audits it; a refusal before it is an error.
    "zvol.resize": async ({ zvol, sizeBytes, confirmation }) => {
      requireZvolSize(sizeBytes);
      let line: ConfirmedJournalLine = { operation: "zvol.resize", target: zvol, identity: undefined, confirmationId: confirmation?.id };
      // Journalled once it is known to be a shrink, or when it came with a confirmation.
      let journalled = confirmation !== undefined;
      try {
        const pool = await guard.knownImportedPool(poolOfDataset(zvol));
        const result = await locks.run(poolLockKey(pool.guid), async () => {
          const checked = await checkResize(context, { target: zvol, sizeBytes });
          const { sizeBytesNow, sizeBytesAfter } = checked;
          if (sizeBytesAfter < sizeBytesNow) {
            journalled = true;
            line = { ...line, identity: resizeIdentity(checked).target };
            confirmations.consume(confirmation?.id, {
              operation: "zvol.resize",
              target: zvol,
              typed: confirmation?.typed ?? "",
              identityNow: resizeIdentity(checked),
            });
          }
          try {
            await fileSystem.resizeZvol(zvol, sizeBytesAfter);
          } catch (error) {
            if (!(error instanceof ZfsOperationFailed || error instanceof CommandFailed)) throw error;
            return { ok: false, message: error.message, sizeBytesBefore: sizeBytesNow, sizeBytesAfter: sizeBytesNow };
          }
          return { ok: true, message: null, sizeBytesBefore: sizeBytesNow, sizeBytesAfter };
        });
        if (journalled) journalConfirmed(logger, line, result.ok ? "ok" : "failed");
        return result;
      } catch (error) {
        if (journalled) journalConfirmedError(logger, line, error);
        throw error;
      }
    },

    "zvol.destroy": ({ zvol, confirmation }) => runConfirmedDestroy(context, "zvol.destroy", zvolDestroySteps, zvol, confirmation),
  };
}
