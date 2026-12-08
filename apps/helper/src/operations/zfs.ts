import type { DatasetSnapshot, ImportablePool } from "@notlost/host";
import type { HelperContext } from "../context.ts";
import { busy, HelperFailure, invalidArguments, notAllowed, notFound } from "../failure.ts";
import { poolLockKey } from "../locks.ts";
import { poolOfDataset } from "../targets.ts";
import type { Handlers } from "../types.ts";

type ZfsOperationName =
  | "pool.listImportable"
  | "pool.listImported"
  | "zfs.version"
  | "pool.import"
  | "pool.importForce"
  | "pool.importReadOnly"
  | "pool.export"
  | "pool.status"
  | "pool.scrub"
  | "dataset.list"
  | "zfs.listSnapshots"
  | "zfs.listHolds"
  | "dataset.mount"
  | "dataset.unmount"
  | "zfs.snapshot"
  | "zfs.hold"
  | "zfs.release"
  | "zfs.destroySnapshots";

const snapshotKey = ({ dataset, name }: DatasetSnapshot) => `${dataset}@${name}`;

export function zfsHandlers(context: HelperContext): Handlers<ZfsOperationName> {
  const { ports, guard, locks, poolUse } = context;
  const { zfs, fileSystem } = ports;

  /** The importable pool with this GUID, never a system pool. */
  async function importablePool(guid: string): Promise<ImportablePool> {
    const pool = (await fileSystem.listImportablePools()).find((candidate) => candidate.guid === guid);
    if (pool === undefined) throw notFound(`No importable pool has GUID ${guid}.`);
    await guard.refuseSystemPool(pool.name);
    return pool;
  }

  /** The snapshot exists on that exact dataset, not only somewhere on its pool. */
  async function requireSnapshot(pool: string, target: DatasetSnapshot): Promise<void> {
    const key = snapshotKey(target);
    if (!(await zfs.listSnapshots(pool)).some((snapshot) => snapshot.fullName === key)) throw notFound(`Snapshot ${key} does not exist.`);
  }

  async function mountOrUnmount(name: string, mounting: boolean): Promise<Record<string, never>> {
    const { pool } = await guard.knownDataset(name);
    await locks.run(poolLockKey(pool.guid), async () => {
      if (mounting) return fileSystem.mountDataset(name);
      if (poolUse.isUsed(pool.name)) throw busy(`Pool ${pool.name} is in use.`);
      return fileSystem.unmountDataset(name);
    });
    return {};
  }

  // Any valid snapshot name, Other ones included: the server is the gate (snapshots 0005). The hold tag is the
  // port's own (`notlost`) and the port never passes `-r`; no argument chooses either.
  async function holdOrRelease(target: DatasetSnapshot, holding: boolean): Promise<Record<string, never>> {
    const { pool } = await guard.knownDataset(target.dataset, { write: true });
    await requireSnapshot(pool.name, target);
    const { dataset, name } = target;
    await locks.run(poolLockKey(pool.guid), () => (holding ? zfs.hold(dataset, name) : zfs.release(dataset, name)));
    return {};
  }

  async function importKnownPool(guid: string, force: boolean): Promise<Record<string, never>> {
    await importablePool(guid);
    if (force && !guard.isKnownPoolGuid(guid)) throw notAllowed(`Pool ${guid} is not a known pool.`);
    await locks.run(poolLockKey(guid), async () => {
      await (force ? fileSystem.importPool(guid, { force: true }) : fileSystem.importPool(guid));
      guard.noteImported(guid);
    });
    return {};
  }

  /**
   * `pool.importReadOnly` (devices 0012): under the pool's lock, a stored two-way Mirror with exactly one side present,
   * that side and the absent one both stored members of it, is imported with `readonly=on`, never forced. Which side
   * is out of date is the server's to know (`missing_since`); the helper checks only what the labels and the stored
   * Pool tell.
   */
  async function importReadOnly(guid: string): Promise<Record<string, never>> {
    await locks.run(poolLockKey(guid), async () => {
      const pool = await importablePool(guid);
      const stored = guard.storedPool(guid);
      if (stored === undefined) throw notAllowed(`Pool ${pool.name} is not a stored Pool.`);
      if (pool.layout !== "mirror") {
        throw notAllowed(`Pool ${pool.name} has a ${pool.layout} layout: only a two-way Mirror opens read-only.`, "unsupported-layout");
      }
      const [present, ...others] = pool.members;
      const [absent, ...moreAbsent] = pool.absentMembers;
      if (present === undefined || absent === undefined || others.length > 0 || moreAbsent.length > 0) {
        throw notAllowed(`Pool ${pool.name} doesn't have exactly one side present: only a lone side opens read-only.`);
      }
      const members = new Set(stored.memberVdevGuids);
      const unknown = [present.vdevGuid, absent].find((vdevGuid) => !members.has(vdevGuid));
      if (unknown !== undefined) throw notAllowed(`Pool ${pool.name} has a side ${unknown}, which isn't a stored member of it.`);
      if (pool.heldElsewhere) throw new HelperFailure("PoolInUseElsewhere", `Pool ${pool.name} is in use by another system.`);
      await fileSystem.importPool(guid, { readOnly: true });
      guard.noteImported(guid);
    });
    return {};
  }

  return {
    // Layout and members come from the pools' labels (devices 0006); the port lists them with each pool.
    "pool.listImportable": async () => ({ pools: await fileSystem.listImportablePools() }),
    "pool.listImported": async () => ({ pools: await fileSystem.listImportedPools() }),
    "zfs.version": () => zfs.version(),

    "pool.import": ({ guid }) => importKnownPool(guid, false),
    "pool.importForce": ({ guid }) => importKnownPool(guid, true),
    "pool.importReadOnly": ({ guid }) => importReadOnly(guid),

    "pool.export": async ({ pool }) => {
      const found = await guard.knownImportedPool(pool);
      await locks.run(poolLockKey(found.guid), async () => {
        if (poolUse.isUsed(pool)) throw busy(`Pool ${pool} is in use.`);
        await fileSystem.exportPool(pool);
      });
      return {};
    },

    // Read-only: only an imported pool's status is read, so it never wakes a disk.
    "pool.status": async ({ pool }) => {
      await guard.knownImportedPool(pool);
      return { status: await fileSystem.poolStatus(pool) };
    },

    // A system pool is refused by the guard, and so is a pool imported read-only, as a scrub writes its repairs.
    // Starting a running scrub and stopping none both succeed.
    "pool.scrub": async ({ pool, action }) => {
      const found = await guard.writableImportedPool(pool);
      await locks.run(poolLockKey(found.guid), () => (action === "start" ? fileSystem.startScrub(pool) : fileSystem.stopScrub(pool)));
      return {};
    },

    "dataset.list": async ({ pool }) => {
      await guard.knownImportedPool(pool);
      return { datasets: await fileSystem.listDatasets(pool) };
    },
    "zfs.listSnapshots": async ({ pool }) => {
      await guard.knownImportedPool(pool);
      return { snapshots: await zfs.listSnapshots(pool) };
    },
    "zfs.listHolds": async ({ dataset, name }) => {
      const { pool } = await guard.knownDataset(dataset);
      await requireSnapshot(pool.name, { dataset, name });
      return { holds: await zfs.listHolds(dataset, name) };
    },

    "dataset.mount": ({ dataset }) => mountOrUnmount(dataset, true),
    "dataset.unmount": ({ dataset }) => mountOrUnmount(dataset, false),

    // Recursive below the dataset, a filesystem or a zvol (both are listed); allowed while a run uses the pool.
    "zfs.snapshot": async ({ dataset, name, label }) => {
      const { pool } = await guard.knownDataset(dataset, { write: true });
      await locks.run(poolLockKey(pool.guid), () => zfs.createSnapshot(dataset, name, label === undefined ? undefined : { label }));
      return {};
    },

    "zfs.hold": (target) => holdOrRelease(target, true),
    "zfs.release": (target) => holdOrRelease(target, false),

    "zfs.destroySnapshots": async ({ targets, dryRun }) => {
      const unique = [...new Map(targets.map((target) => [snapshotKey(target), target])).values()];
      const pools = new Set(unique.map((target) => poolOfDataset(target.dataset)));
      if (pools.size > 1) throw invalidArguments("The targets are on more than one pool.");
      const [first] = unique;
      if (first === undefined) throw invalidArguments("No target to destroy.");
      // A dry run writes nothing, so it may plan on a pool imported read-only.
      const { pool, datasets } = await guard.knownDataset(first.dataset, { write: !dryRun });
      const known = new Set(datasets.map((dataset) => dataset.name));
      const unknown = unique.find((target) => !known.has(target.dataset));
      if (unknown !== undefined) throw notFound(`Dataset ${unknown.dataset} does not exist.`);
      const existing = new Set((await zfs.listSnapshots(pool.name)).map((snapshot) => snapshot.fullName));
      const missing = unique.find((target) => !existing.has(snapshotKey(target)));
      if (missing !== undefined) throw notFound(`Snapshot ${snapshotKey(missing)} does not exist.`);
      const destroy = () => zfs.destroySnapshots(unique, { dryRun });
      // A dry run changes nothing, so it needs no lock.
      const { results, totalReclaimBytes } = await (dryRun ? destroy() : locks.run(poolLockKey(pool.guid), destroy));
      return { results: results.map((result) => ({ ...result, candidates: [...result.candidates] })), totalReclaimBytes };
    },
  };
}
