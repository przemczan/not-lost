import type { PoolLayout, PoolMember, PoolScan } from "../ports/fileSystem.ts";
import type { ZfsVersion } from "../ports/zfs.ts";
import { FakeFileSystem } from "./fileSystem.ts";
import { FakeZfsPort } from "./zfs.ts";
import {
  FakeZfsState,
  mountsOnImport,
  type FakeDataset,
  type FakeDatasetSeed,
  type FakePool,
  type FakePoolSeed,
  type FakeSnapshotSeed,
} from "./zfsState.ts";

function defaultLayout(members: readonly PoolMember[]): PoolLayout {
  if (members.length <= 1) return "single";
  return members.length === 2 && members[0]?.disk !== members[1]?.disk ? "mirror" : "other";
}

/**
 * One in-memory ZFS host: pools, datasets, snapshots, clones and the version, with the seed methods. It hands out
 * its two views, `.fileSystem` and `.zfs`, each with its own failure injection, so the fakes of the two ports can
 * never disagree (platform 0015).
 */
export class FakeZfsHost {
  readonly fileSystem: FakeFileSystem;
  readonly zfs: FakeZfsPort;
  private readonly state: FakeZfsState;

  constructor({ clock = () => Math.floor(Date.now() / 1000) }: { readonly clock?: () => number } = {}) {
    this.state = new FakeZfsState(clock);
    this.fileSystem = new FakeFileSystem(this.state);
    this.zfs = new FakeZfsPort(this.state);
  }

  setVersion(version: ZfsVersion): void {
    this.state.zfsVersion = version;
  }

  addPool({
    name,
    guid = this.state.nextGuid(),
    imported = false,
    heldElsewhere = false,
    devices,
    members,
    layout,
    datasets = [],
  }: FakePoolSeed): string {
    const poolMembers =
      members ?? (devices ?? []).map((disk) => ({ vdevGuid: this.state.nextGuid(), disk, partitionUuid: null, wholeDisk: true }));
    const poolDevices = devices ?? [...new Set(poolMembers.map((member) => member.disk))];
    const pool: FakePool = {
      name,
      guid,
      imported,
      heldElsewhere,
      devices: poolDevices,
      layout: layout ?? defaultLayout(poolMembers),
      members: poolMembers,
      datasets: new Map(),
      scan: null,
    };
    this.state.pools.set(name, pool);
    for (const seed of [{ name: "" }, ...datasets]) this.addDataset(name, seed);
    return guid;
  }

  /** Adds a dataset to a seeded pool, mounted when the pool is imported and it mounts by itself. `""` is the root. */
  addDataset(poolName: string, seed: FakeDatasetSeed): void {
    const pool = this.requirePool(poolName);
    const name = seed.name === "" ? poolName : `${poolName}/${seed.name}`;
    const type = seed.type ?? "filesystem";
    const dataset: FakeDataset =
      type === "zvol"
        ? {
            type,
            mounted: false,
            mountpoint: null,
            mountpointInherited: false,
            canMount: null,
            encrypted: seed.encrypted ?? false,
            usedBytes: seed.usedBytes ?? 0,
          }
        : {
            type,
            mounted: false,
            mountpoint: seed.mountpoint === undefined ? `/${name}` : seed.mountpoint,
            // A pool's root dataset has its mountpoint by default; any other takes it from its parent.
            mountpointInherited: seed.mountpoint === undefined && seed.name !== "",
            canMount: seed.canMount ?? "on",
            encrypted: seed.encrypted ?? false,
            usedBytes: seed.usedBytes ?? 0,
          };
    dataset.mounted = pool.imported && mountsOnImport(dataset);
    pool.datasets.set(name, dataset);
  }

  /** Sets a seeded pool's last or running scrub or resilver, such as a resilver running; null for none ever. */
  seedScan(poolName: string, scan: PoolScan | null): void {
    this.requirePool(poolName).scan = scan === null ? null : { ...scan };
  }

  /**
   * Moves a seeded pool's running scan on: to `progress` (0 to 1), or to its end with `finish`, which sets progress 1
   * and `finishedAt` to the clock's time. Throws when none runs.
   */
  advanceScan(poolName: string, { progress, finish = false }: { readonly progress?: number; readonly finish?: boolean }): void {
    const pool = this.requirePool(poolName);
    const scan = pool.scan;
    if (scan?.state !== "running") throw new Error(`No scan runs on seeded pool ${poolName}.`);
    pool.scan = finish
      ? { ...scan, state: "finished", progress: 1, finishedAt: this.state.now() }
      : { ...scan, progress: Math.min(1, Math.max(0, progress ?? scan.progress)) };
  }

  private requirePool(poolName: string): FakePool {
    const pool = this.state.pools.get(poolName);
    if (pool === undefined) throw new Error(`No seeded pool ${poolName}.`);
    return pool;
  }

  addSnapshot(seed: FakeSnapshotSeed): void {
    this.state.addSnapshot(seed);
  }

  addClone(origin: string, cloneName: string): void {
    this.state.clones.set(cloneName, origin);
  }
}
