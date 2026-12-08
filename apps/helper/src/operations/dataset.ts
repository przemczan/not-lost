import type { HelperContext } from "../context.ts";
import { invalidArguments, notAllowed } from "../failure.ts";
import { inheritedFolder, isInTree, parentOf, requireFilesystemParent } from "../guards/datasetTarget.ts";
import { poolLockKey } from "../locks.ts";
import { poolOfDataset } from "../targets.ts";
import type { Handlers } from "../types.ts";
import {
  datasetDestroySteps,
  datasetIdentityTarget,
  groupGoes,
  journalConfirmed,
  journalConfirmedError,
  type ConfirmedJournalLine,
} from "./confirmation.ts";

type DatasetOperationName = "dataset.create" | "dataset.rename" | "dataset.destroy";

export function datasetHandlers(context: HelperContext): Handlers<DatasetOperationName> {
  const { ports, guard, datasetTargets, locks, confirmations, logger } = context;
  const { fileSystem } = ports;

  return {
    // Not a destructive target: no Busy while the pool is used, as a snapshot isn't refused either. The folder it would
    // mount on is checked, so it never hides files or another mount.
    "dataset.create": async ({ dataset }) => {
      if (parentOf(dataset) === null) throw invalidArguments(`${dataset} is a pool's name: a new dataset goes inside a pool.`);
      const pool = await guard.knownImportedPool(poolOfDataset(dataset));
      await locks.run(poolLockKey(pool.guid), async () => {
        const datasets = await fileSystem.listDatasets(pool.name);
        if (datasets.some((candidate) => candidate.name === dataset)) throw notAllowed(`${dataset} already exists.`, "name-taken");
        const parent = requireFilesystemParent(datasets, dataset);
        const folder = inheritedFolder(parent.mountpoint, dataset);
        if (folder !== null) await datasetTargets.refuseOccupiedFolder(folder);
        await fileSystem.createDataset(dataset);
      });
      return {};
    },

    "dataset.rename": async ({ dataset, newName }) => {
      if (poolOfDataset(newName) !== poolOfDataset(dataset)) {
        throw invalidArguments(`${newName} is in another pool: a dataset is renamed inside its own pool.`);
      }
      const pool = await guard.knownImportedPool(poolOfDataset(dataset));
      await locks.run(poolLockKey(pool.guid), async () => {
        const { dataset: target, datasets } = await datasetTargets.filesystemTarget(dataset);
        if (isInTree(newName, dataset)) throw invalidArguments(`${newName} is ${dataset} itself or below it.`);
        if (datasets.some((candidate) => candidate.name === newName)) throw notAllowed(`${newName} already exists.`, "name-taken");
        const newParent = requireFilesystemParent(datasets, newName);
        // An inherited mountpoint follows the new name; one set on the dataset itself stays where it is.
        const oldParent = datasets.find((candidate) => candidate.name === parentOf(dataset));
        const inherits = target.mountpoint !== null && target.mountpoint === inheritedFolder(oldParent?.mountpoint ?? null, dataset);
        const folder = inherits ? inheritedFolder(newParent.mountpoint, newName) : null;
        if (folder !== null) await datasetTargets.refuseOccupiedFolder(folder);
        await fileSystem.renameDataset(dataset, newName);
      });
      return {};
    },

    // The checks, the dry run and the confirmation all run under the lock, before `zfs destroy -r`. Once the command
    // ran its failure is an answer (`ok: false`), so the server audits it; a refusal before it is an error.
    "dataset.destroy": async ({ dataset, confirmation }) => {
      let line: ConfirmedJournalLine = {
        operation: "dataset.destroy",
        target: dataset,
        identity: undefined,
        confirmationId: confirmation?.id,
      };
      try {
        const pool = await guard.knownImportedPool(poolOfDataset(dataset));
        const result = await locks.run(poolLockKey(pool.guid), async () => {
          const checked = await datasetDestroySteps.check(context, dataset);
          line = { ...line, identity: datasetIdentityTarget(checked) };
          const plan = await datasetDestroySteps.dryRun(context, checked).catch((error: unknown) => {
            // The plan worked when the confirmation was issued, so the target has changed since. The confirmation is
            // used up all the same, and a missing or wrong one is still told as such.
            confirmations.consume(confirmation?.id, {
              operation: "dataset.destroy",
              target: dataset,
              typed: confirmation?.typed ?? "",
              identityNow: { target: datasetIdentityTarget(checked), goes: [] },
            });
            throw error;
          });
          confirmations.consume(confirmation?.id, {
            operation: "dataset.destroy",
            target: dataset,
            typed: confirmation?.typed ?? "",
            identityNow: datasetDestroySteps.identity(checked, plan),
          });
          const outcome = await fileSystem.destroy(dataset, { dryRun: false });
          // On a failure the host lists nothing, so the answer names what the command was to take.
          return outcome.ok
            ? { ok: true, message: null, goes: groupGoes(outcome.candidates), reclaimBytes: outcome.reclaimBytes }
            : { ok: false, message: outcome.message, goes: plan.goes, reclaimBytes: 0 };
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
