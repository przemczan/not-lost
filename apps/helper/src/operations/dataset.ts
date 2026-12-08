import { inheritedMountpoint, propertyAppliesTo, propertyChangeEntries } from "@notlost/host";
import type { HelperContext } from "../context.ts";
import { aboutProperty, busy, invalidArguments, notAllowed } from "../failure.ts";
import { inheritedFolder, isInTree, parentOf, requireFilesystemParent } from "../guards/datasetTarget.ts";
import { poolFolder, portChanges, requireAllowedMountpoint, requireOfferedCompression } from "../guards/properties.ts";
import { poolLockKey } from "../locks.ts";
import { poolOfDataset, type KnownDataset } from "../targets.ts";
import type { Handlers } from "../types.ts";
import {
  datasetDestroySteps,
  datasetIdentityTarget,
  groupGoes,
  journalConfirmed,
  journalConfirmedError,
  type ConfirmedJournalLine,
} from "./confirmation.ts";

type DatasetOperationName = "dataset.create" | "dataset.getProperties" | "dataset.setProperties" | "dataset.rename" | "dataset.destroy";

/** A filesystem a mountpoint change moves: where it mounts now and where it would, each `null` for nowhere. */
interface MountMove {
  readonly from: string | null;
  readonly to: string | null;
}

export function datasetHandlers(context: HelperContext): Handlers<DatasetOperationName> {
  const { ports, guard, datasetTargets, locks, confirmations, logger, poolUse, mountpointRoots } = context;
  const { fileSystem } = ports;

  /**
   * Whether `below` inherits its mountpoint from `dataset`, or would once `dataset` has its own: no filesystem between
   * them, `below` included, has its own.
   */
  async function followsMountpoint(below: string, dataset: string): Promise<boolean> {
    const reading = (await fileSystem.getProperties(below)).mountpoint;
    if (reading === undefined || reading.source === "local") return false;
    return reading.inheritedFrom === null || reading.inheritedFrom === dataset || !isInTree(reading.inheritedFrom, dataset);
  }

  /**
   * A mountpoint change moves the dataset and each filesystem below it that inherits its mountpoint. Each new path
   * goes through the Mountpoints rule and the mount-path check; a path that stays the same needs neither, so nothing
   * is refused for being mounted where it already is. `"inherit"` on the root dataset is `/<pool>`.
   */
  async function refuseMountpointMove(known: KnownDataset, change: string | null): Promise<void> {
    const { pool, dataset, datasets } = known;
    await datasetTargets.refuseTreeInUse(known);
    const parent = parentOf(dataset.name);
    const to =
      change !== "inherit"
        ? change
        : parent === null
          ? poolFolder(mountpointRoots, pool.name)
          : inheritedMountpoint(datasets.find((candidate) => candidate.name === parent)?.mountpoint ?? null, parent, dataset.name);
    const moves: MountMove[] = [{ from: dataset.mountpoint, to }];
    for (const below of datasets) {
      if (below.type !== "filesystem" || below.name === dataset.name || !isInTree(below.name, dataset.name)) continue;
      if (await followsMountpoint(below.name, dataset.name)) {
        moves.push({ from: below.mountpoint, to: inheritedMountpoint(to, dataset.name, below.name) });
      }
    }
    for (const move of moves) {
      if (move.to === null || move.to === move.from) continue;
      requireAllowedMountpoint(mountpointRoots, pool.name, move.to);
      await datasetTargets.refuseOccupiedFolder(move.to);
    }
  }

  return {
    // Not a destructive target: no Busy while the pool is used, as a snapshot isn't refused either. The folder it would
    // mount on, inherited or given, is checked, so it never hides files or another mount.
    "dataset.create": async (args) => {
      const { dataset } = args;
      const properties = portChanges(args.properties ?? {});
      if (parentOf(dataset) === null) throw invalidArguments(`${dataset} is a pool's name: a new dataset goes inside a pool.`);
      const pool = await guard.knownImportedPool(poolOfDataset(dataset));
      requireOfferedCompression(properties.compression, fileSystem.compressionAlgorithms());
      const { mountpoint } = properties;
      const given = mountpoint !== undefined && mountpoint !== "inherit";
      if (given && mountpoint !== null) requireAllowedMountpoint(mountpointRoots, pool.name, mountpoint);
      await locks.run(poolLockKey(pool.guid), async () => {
        const datasets = await fileSystem.listDatasets(pool.name);
        if (datasets.some((candidate) => candidate.name === dataset)) throw notAllowed(`${dataset} already exists.`, "name-taken");
        const parent = requireFilesystemParent(datasets, dataset);
        const folder = given ? mountpoint : inheritedFolder(parent.mountpoint, dataset);
        if (folder !== null) await aboutProperty(given ? "mountpoint" : undefined, () => datasetTargets.refuseOccupiedFolder(folder));
        await fileSystem.createDataset(dataset, properties);
      });
      return {};
    },

    "dataset.getProperties": async ({ dataset }) => {
      await guard.knownDataset(dataset);
      return { properties: await fileSystem.getProperties(dataset), compressionAlgorithms: [...fileSystem.compressionAlgorithms()] };
    },

    // No confirmation: each change is undone by another. Under the pool's lock, as a mountpoint change moves mounts.
    "dataset.setProperties": async (args) => {
      const { dataset } = args;
      const changes = portChanges(args.changes);
      const pool = await guard.knownImportedPool(poolOfDataset(dataset));
      await locks.run(poolLockKey(pool.guid), async () => {
        const known = await guard.knownDataset(dataset);
        const entries = propertyChangeEntries(changes);
        for (const [property] of entries) {
          if (!propertyAppliesTo(property, known.dataset.type)) {
            throw notAllowed(`${property} doesn't apply to a ${known.dataset.type}.`, "property-not-applicable", property);
          }
        }
        requireOfferedCompression(changes.compression, fileSystem.compressionAlgorithms());
        if (changes.mountpoint === null && parentOf(dataset) === null) {
          throw notAllowed(`${dataset} is the pool's root dataset: it always has a mountpoint.`, "root-mountpoint", "mountpoint");
        }
        // Moving a mount or making it read-only would pull it from under a run or a file stream.
        if ((changes.mountpoint !== undefined || changes.readOnly !== undefined) && poolUse.isUsed(pool.name)) {
          throw busy(`Pool ${pool.name} is in use.`);
        }
        const { mountpoint } = changes;
        if (mountpoint !== undefined) await aboutProperty("mountpoint", () => refuseMountpointMove(known, mountpoint));
        // A host failure of a single change is about that property; with several, ZFS's message alone says which.
        await aboutProperty(entries.length === 1 ? entries[0]?.[0] : undefined, () => fileSystem.setProperties(dataset, changes));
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
