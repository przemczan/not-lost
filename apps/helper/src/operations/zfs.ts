import type { ImportablePool } from "@notlost/host";
import { NOTLOST_SNAPSHOT_PREFIX } from "@notlost/contracts";
import type { HelperContext } from "../context.ts";
import { busy, notAllowed, notFound } from "../failure.ts";
import { poolLockKey } from "../locks.ts";
import type { Handlers } from "../types.ts";

type ZfsOperationName =
  | "zpool.listImportable"
  | "zpool.listImported"
  | "zfs.version"
  | "zpool.import"
  | "zpool.importForce"
  | "zpool.export"
  | "zfs.listDatasets"
  | "zfs.listSnapshots"
  | "zfs.listHolds"
  | "zfs.mount"
  | "zfs.unmount"
  | "zfs.snapshot"
  | "zfs.hold"
  | "zfs.release"
  | "zfs.destroySnapshots";

// Defence in depth: the contract schema already requires the prefix.
function requireOwnedSnapshotName(name: string): void {
  if (!name.startsWith(NOTLOST_SNAPSHOT_PREFIX)) throw notAllowed(`Snapshot ${name} is not one NotLost made.`);
}

export function zfsHandlers(context: HelperContext): Handlers<ZfsOperationName> {
  const { ports, guard, locks, poolUse } = context;
  const zfs = ports.zfs;

  /** The importable pool with this GUID, never a system pool. */
  async function importablePool(guid: string): Promise<ImportablePool> {
    const pool = (await zfs.listImportablePools()).find((candidate) => candidate.guid === guid);
    if (pool === undefined) throw notFound(`No importable pool has GUID ${guid}.`);
    await guard.refuseSystemPool(pool.name);
    return pool;
  }

  async function requireSnapshot(pool: string, name: string): Promise<void> {
    if (!(await zfs.listSnapshots(pool)).some((snapshot) => snapshot.name === name)) {
      throw notFound(`Snapshot ${pool}@${name} does not exist.`);
    }
  }

  async function mountOrUnmount(dataset: string, mounting: boolean): Promise<Record<string, never>> {
    const poolName = dataset.split("/", 1)[0] ?? dataset;
    const pool = await guard.knownImportedPool(poolName);
    if (!(await zfs.listDatasets(poolName)).some((candidate) => candidate.name === dataset)) {
      throw notFound(`Dataset ${dataset} does not exist.`);
    }
    await locks.run(poolLockKey(pool.guid), async () => {
      if (mounting) return zfs.mountDataset(dataset);
      if (poolUse.isUsed(poolName)) throw busy(`Pool ${poolName} is in use.`);
      return zfs.unmountDataset(dataset);
    });
    return {};
  }

  // The hold tag is the port's own (`notlost`); no argument chooses it.
  async function holdOrRelease(pool: string, name: string, holding: boolean): Promise<Record<string, never>> {
    const found = await guard.knownImportedPool(pool);
    requireOwnedSnapshotName(name);
    await requireSnapshot(pool, name);
    await locks.run(poolLockKey(found.guid), () => (holding ? zfs.hold(pool, name) : zfs.release(pool, name)));
    return {};
  }

  async function importKnownPool(guid: string, force: boolean): Promise<Record<string, never>> {
    await importablePool(guid);
    if (force && !guard.isKnownPoolGuid(guid)) throw notAllowed(`Pool ${guid} is not a known disk's.`);
    await locks.run(poolLockKey(guid), async () => {
      await (force ? zfs.importPool(guid, { force: true }) : zfs.importPool(guid));
      guard.noteImported(guid);
    });
    return {};
  }

  return {
    "zpool.listImportable": async () => ({ pools: await zfs.listImportablePools() }),
    "zpool.listImported": async () => ({ pools: await zfs.listImportedPools() }),
    "zfs.version": () => zfs.version(),

    "zpool.import": ({ guid }) => importKnownPool(guid, false),
    "zpool.importForce": ({ guid }) => importKnownPool(guid, true),

    "zpool.export": async ({ pool }) => {
      const found = await guard.knownImportedPool(pool);
      await locks.run(poolLockKey(found.guid), async () => {
        if (poolUse.isUsed(pool)) throw busy(`Pool ${pool} is in use.`);
        await zfs.exportPool(pool);
      });
      return {};
    },

    "zfs.listDatasets": async ({ pool }) => {
      await guard.knownImportedPool(pool);
      return { datasets: await zfs.listDatasets(pool) };
    },
    "zfs.listSnapshots": async ({ pool }) => {
      await guard.knownImportedPool(pool);
      return { snapshots: await zfs.listSnapshots(pool) };
    },
    "zfs.listHolds": async ({ pool, name }) => {
      await guard.knownImportedPool(pool);
      await requireSnapshot(pool, name);
      return { holds: await zfs.listHolds(pool, name) };
    },

    "zfs.mount": ({ dataset }) => mountOrUnmount(dataset, true),
    "zfs.unmount": ({ dataset }) => mountOrUnmount(dataset, false),

    // Allowed while a run uses the pool.
    "zfs.snapshot": async ({ pool, name, label }) => {
      const found = await guard.knownImportedPool(pool);
      await locks.run(poolLockKey(found.guid), () => zfs.createSnapshot(pool, name, label === undefined ? undefined : { label }));
      return {};
    },

    "zfs.hold": ({ pool, name }) => holdOrRelease(pool, name, true),
    "zfs.release": ({ pool, name }) => holdOrRelease(pool, name, false),

    "zfs.destroySnapshots": async ({ pool, names, dryRun }) => {
      const found = await guard.knownImportedPool(pool);
      const unique = [...new Set(names)];
      for (const name of unique) requireOwnedSnapshotName(name);
      const existing = new Set((await zfs.listSnapshots(pool)).map((snapshot) => snapshot.name));
      const missing = unique.find((name) => !existing.has(name));
      if (missing !== undefined) throw notFound(`Snapshot ${pool}@${missing} does not exist.`);
      const destroy = () => zfs.destroySnapshots(pool, unique, { dryRun });
      // A dry run changes nothing, so it needs no lock.
      const { results, totalReclaimBytes } = await (dryRun ? destroy() : locks.run(poolLockKey(found.guid), destroy));
      return { results: results.map((result) => ({ ...result, candidates: [...result.candidates] })), totalReclaimBytes };
    },
  };
}
