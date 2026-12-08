import { MEBIBYTE, type PoolLayout, type PoolMember, type PoolScan } from "../ports/fileSystem.ts";
import type { ZfsVersion } from "../ports/zfs.ts";
import type { FakeDiskPreparation } from "./diskPreparation.ts";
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

function defaultLayout(members: readonly PoolMember[], absentMembers: readonly string[]): PoolLayout {
  const sides = members.length + absentMembers.length;
  if (sides <= 1) return "single";
  if (sides !== 2) return "other";
  return absentMembers.length > 0 || members[0]?.disk !== members[1]?.disk ? "mirror" : "other";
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

  /**
   * `devices` are the disks `fileSystem.createPool` makes pools on, resolving each `DeviceRef` and marking it a
   * `zfs_member`; without them, `createPool` finds no device.
   */
  constructor({
    clock = () => Math.floor(Date.now() / 1000),
    devices,
  }: { readonly clock?: () => number; readonly devices?: FakeDiskPreparation } = {}) {
    this.state = new FakeZfsState(clock);
    this.fileSystem = new FakeFileSystem(this.state, devices ?? null);
    this.zfs = new FakeZfsPort(this.state);
  }

  setVersion(version: ZfsVersion): void {
    this.state.zfsVersion = version;
  }

  addPool({
    name,
    guid = this.state.nextGuid(),
    imported = false,
    readOnly = false,
    heldElsewhere = false,
    devices,
    members,
    absentMembers = [],
    layout,
    datasets = [],
  }: FakePoolSeed): string {
    const poolMembers =
      members ??
      (devices ?? []).map((disk) => ({
        vdevGuid: this.state.nextGuid(),
        disk,
        partitionUuid: null,
        partitionNumber: null,
        wholeDisk: true,
      }));
    const poolDevices = devices ?? [...new Set(poolMembers.map((member) => member.disk))];
    const pool: FakePool = {
      name,
      guid,
      imported,
      readOnly: imported && readOnly,
      heldElsewhere,
      devices: poolDevices,
      layout: layout ?? defaultLayout(poolMembers, absentMembers),
      members: poolMembers,
      absentMembers: [...absentMembers],
      replacements: [],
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
    // A seeded mountpoint is the dataset's own value; without one, a dataset inherits it (the root's is the default).
    const dataset: FakeDataset = {
      type,
      mounted: false,
      local: type === "filesystem" && seed.mountpoint !== undefined ? { mountpoint: seed.mountpoint } : {},
      canMount: type === "zvol" ? null : (seed.canMount ?? "on"),
      encrypted: seed.encrypted ?? false,
      usedBytes: seed.usedBytes ?? 0,
      sizeBytes: type === "zvol" ? (seed.sizeBytes ?? MEBIBYTE) : null,
      sparse: type === "zvol" ? (seed.sparse ?? false) : null,
    };
    pool.datasets.set(name, dataset);
    dataset.mounted = pool.imported && mountsOnImport(pool.datasets, name);
  }

  /** Sets a seeded pool's last or running scrub or resilver, such as a resilver running; null for none ever. */
  seedScan(poolName: string, scan: PoolScan | null): void {
    this.requirePool(poolName).scan = scan === null ? null : { ...scan };
  }

  /**
   * Moves a seeded pool's running scan on: to `progress` (0 to 1), or to its end with `finish`, which sets progress 1
   * and `finishedAt` to the clock's time, and for a resilver detaches the old leaves being replaced (`finishResilver`).
   * Throws when none runs.
   */
  advanceScan(poolName: string, { progress, finish = false }: { readonly progress?: number; readonly finish?: boolean }): void {
    const pool = this.requirePool(poolName);
    const scan = pool.scan;
    if (scan?.state !== "running") throw new Error(`No scan runs on seeded pool ${poolName}.`);
    if (finish && scan.kind === "resilver") this.state.finishResilver(pool);
    else if (finish) pool.scan = { ...scan, state: "finished", progress: 1, finishedAt: this.state.now() };
    else pool.scan = { ...scan, progress: Math.min(1, Math.max(0, progress ?? scan.progress)) };
  }

  /**
   * Ends the resilver `attachMirrorDevice` or `replaceMirrorDevice` started (`advanceScan` with `finish` does the
   * same): the scan finished, and each old leaf being replaced detached, as ZFS does. Throws when no resilver runs.
   */
  finishResilver(poolName: string): void {
    this.state.finishResilver(this.requirePool(poolName));
  }

  /**
   * Sets which sides of a seeded pool are present, such as a mirror's other disk coming back: `absentMembers` are
   * the vdev GUIDs of the sides with no disk present.
   */
  setPoolMembers(poolName: string, members: readonly PoolMember[], absentMembers: readonly string[] = []): void {
    const pool = this.requirePool(poolName);
    pool.members = [...members];
    pool.absentMembers = [...absentMembers];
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
