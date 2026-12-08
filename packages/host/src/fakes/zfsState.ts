import { ZfsOperationFailed, type ZfsFailureReason } from "../errors.ts";
import {
  inheritedMountpoint,
  type CanMount,
  type DatasetProperties,
  type DatasetPropertyChanges,
  type DatasetType,
  type PoolLayout,
  type PoolMember,
  type PoolScan,
  type PropertyReading,
} from "../ports/fileSystem.ts";
import type { ZfsVersion } from "../ports/zfs.ts";

export interface FakeDatasetSeed {
  /** Relative to the pool: `data` is `pool/data`, `data/child` is `pool/data/child`. */
  readonly name: string;
  /** Default `filesystem`. A zvol is never mounted and has no mountpoint or canmount. */
  readonly type?: DatasetType;
  /** A filesystem's; default `on`. Ignored for a zvol. */
  readonly canMount?: CanMount;
  /**
   * A filesystem's own mountpoint, null for `none` or `legacy`. Default: inherited, the parent's followed by its name
   * (`/<full name>` when no ancestor sets one). Ignored for a zvol.
   */
  readonly mountpoint?: string | null;
  readonly encrypted?: boolean;
  /** The bytes its own data takes, without its children and snapshots; default 0. */
  readonly usedBytes?: number;
  /** A zvol's `volsize`, a whole number of MiB; default 1 MiB. Ignored for a filesystem. */
  readonly sizeBytes?: number;
  /** A zvol is thin (`-s`); default thick. Ignored for a filesystem. */
  readonly sparse?: boolean;
}

export interface FakePoolSeed {
  readonly name: string;
  readonly guid?: string;
  /** Imported pools have their datasets mounted. Default: not imported. */
  readonly imported?: boolean;
  /** Imported with `readonly=on` (devices 0012). Default: false. */
  readonly readOnly?: boolean;
  readonly heldElsewhere?: boolean;
  /** Kernel names of the disks under the pool, such as `sdb`. Default: the disks of `members`, else none. */
  readonly devices?: readonly string[];
  /**
   * Its leaf devices, as read from their labels. Default: one Whole disk member per device, each with a new vdev GUID.
   */
  readonly members?: readonly PoolMember[];
  /**
   * The vdev GUIDs of the mirror's sides whose disk is not present, as the present side's label names them (devices
   * 0007): `members: [sideA], absentMembers: ["8002"]` is a mirror whose other side's disk is gone. Default: none.
   */
  readonly absentMembers?: readonly string[];
  /**
   * Default: `single` for one member or none and no absent member, `mirror` for two sides on two different disks or
   * with one absent, `other` otherwise.
   */
  readonly layout?: PoolLayout;
  /** Datasets besides the root, which is always there; a seed named `""` sets the root's own mountpoint or canmount. */
  readonly datasets?: readonly FakeDatasetSeed[];
}

/** One snapshot on one dataset alone, such as an Other one (`autosnap_2026-01-01_00:00:00_daily`) on a child. */
export interface FakeSnapshotSeed {
  /** Full dataset name, such as `pool/data`. */
  readonly dataset: string;
  /** Any name, not only the app's own. */
  readonly name: string;
  readonly createdAtEpochSeconds?: number;
  readonly usedBytes?: number;
  readonly label?: string | null;
  /** Hold tags, such as `notlost` or one someone else made. */
  readonly holds?: readonly string[];
}

/** A dataset's own property values, those `zfs get` gives the source `local`; any other is inherited or default. */
export interface FakePropertyValues {
  readonly compression?: string | undefined;
  readonly readOnly?: boolean | undefined;
  readonly quotaBytes?: number | null | undefined;
  readonly reservationBytes?: number | null | undefined;
  /** `null` for `none`, and for `legacy`, which a seed may give. */
  readonly mountpoint?: string | null | undefined;
  readonly accessTime?: boolean | undefined;
}

export interface FakeDataset {
  readonly type: DatasetType;
  mounted: boolean;
  /** Its own values; the others come from its ancestors or the defaults (`propertyOf`). */
  local: FakePropertyValues;
  readonly canMount: CanMount | null;
  readonly encrypted: boolean;
  /** Its own data, without its children and snapshots. */
  readonly usedBytes: number;
  /** A zvol's `volsize`; null for a filesystem. */
  sizeBytes: number | null;
  /** A zvol is thin; null for a filesystem. */
  readonly sparse: boolean | null;
}

/** Every imported fake pool's size and space, as `listImportedPools` answers them; `available` is the free space. */
export const FAKE_POOL_SIZE_BYTES = 1 << 30;
export const FAKE_POOL_ALLOCATED_BYTES = 1 << 20;
export const FAKE_POOL_FREE_BYTES = FAKE_POOL_SIZE_BYTES - FAKE_POOL_ALLOCATED_BYTES;

/**
 * A leaf being replaced (`zpool replace`) until the resilver ends: its old leaf, in `members` when present, else in
 * neither listing, as a label shows a `replacing` vdev with a leaf present; and the new leaf, in `members`.
 */
export interface FakeReplacement {
  readonly oldVdevGuid: string;
  readonly newVdevGuid: string;
  /** The old leaf has no device: the status shows it unavailable, and the pool degraded. */
  readonly oldMissing: boolean;
  /** The pool's layout once the old leaf is detached: a Single pool being replaced reads as `other` meanwhile. */
  readonly layoutAfter: PoolLayout;
}

export interface FakePool {
  readonly name: string;
  readonly guid: string;
  imported: boolean;
  /** Imported with `readonly=on`: every write is refused, as ZFS refuses it, until it is exported (devices 0012). */
  readOnly: boolean;
  heldElsewhere: boolean;
  devices: readonly string[];
  layout: PoolLayout;
  members: readonly PoolMember[];
  /** The vdev GUIDs of the sides with no disk present; listed by both listings, never in `members`. */
  absentMembers: readonly string[];
  /** The leaves being replaced, each detached when the resilver finishes (`finishResilver`). */
  replacements: FakeReplacement[];
  readonly datasets: Map<string, FakeDataset>;
  /** The last or running scrub or resilver; null when there was none. */
  scan: PoolScan | null;
}

export interface FakeSnapshot {
  readonly dataset: string;
  readonly name: string;
  readonly createdAtEpochSeconds: number;
  readonly usedBytes: number;
  readonly label: string | null;
  readonly holds: Map<string, string>;
}

export const poolOf = (dataset: string) => dataset.split("/", 1)[0] ?? dataset;
/** `pool/a/b` is `pool/a`'s; a pool's root has no parent. */
export const parentOf = (dataset: string): string | null => (dataset.includes("/") ? dataset.slice(0, dataset.lastIndexOf("/")) : null);
/** Whether `dataset` is `root` or below it. */
export const isInTree = (dataset: string, root: string) => dataset === root || dataset.startsWith(`${root}/`);
/** ZFS's own refusal of a name that is not a dataset's, such as a snapshot's or one with an empty part. */
export function invalidDatasetName(name: string): string | null {
  if (name.includes("@")) return "snapshot delimiter '@' is not expected here";
  if (name.includes("#")) return "bookmark delimiter '#' is not expected here";
  if (name.startsWith("-") || name.split("/").includes("")) return "invalid character in name";
  return null;
}
export const fullName = (snapshot: { readonly dataset: string; readonly name: string }) => `${snapshot.dataset}@${snapshot.name}`;

type PropertyName = keyof FakePropertyValues;
type PropertyValue<Name extends PropertyName> = Exclude<FakePropertyValues[Name], undefined>;
type Resolved<Name extends PropertyName> = Omit<PropertyReading<PropertyValue<Name>>, "valueIfInherited">;

/** OpenZFS's defaults; a mountpoint's is the dataset's own name below `/` (`defaultOf`). */
const DEFAULTS = { compression: "off", readOnly: false, quotaBytes: null, reservationBytes: null, accessTime: true } as const;

function defaultOf<Name extends PropertyName>(property: Name, dataset: string): PropertyValue<Name>;
function defaultOf(property: PropertyName, dataset: string): PropertyValue<PropertyName> {
  return property === "mountpoint" ? `/${dataset}` : DEFAULTS[property];
}

/** A dataset's own value of a property, if it has one. */
function localOf<Name extends PropertyName>(
  datasets: ReadonlyMap<string, FakeDataset>,
  dataset: string,
  property: Name,
): PropertyValue<Name> | undefined;
function localOf(
  datasets: ReadonlyMap<string, FakeDataset>,
  dataset: string,
  property: PropertyName,
): PropertyValue<PropertyName> | undefined {
  return datasets.get(dataset)?.local[property];
}

/**
 * A property's value and source, as ZFS resolves it: the dataset's own value, else the nearest ancestor's (a
 * mountpoint followed down to the dataset), else the default. Quota and reservation are never inherited.
 */
function resolve<Name extends PropertyName>(datasets: ReadonlyMap<string, FakeDataset>, dataset: string, property: Name): Resolved<Name> {
  const own = localOf(datasets, dataset, property);
  if (own !== undefined) return { value: own, source: "local", inheritedFrom: null };
  if (property !== "quotaBytes" && property !== "reservationBytes") {
    for (let ancestor = parentOf(dataset); ancestor !== null; ancestor = parentOf(ancestor)) {
      const value = localOf(datasets, ancestor, property);
      if (value === undefined) continue;
      return { value: followDown(property, value, ancestor, dataset), source: "inherited", inheritedFrom: ancestor };
    }
  }
  return { value: defaultOf(property, dataset), source: "default", inheritedFrom: null };
}

/** An ancestor's value as `dataset` inherits it: the same, but a mountpoint is followed down. */
function followDown<Name extends PropertyName>(
  property: Name,
  value: PropertyValue<Name>,
  ancestor: string,
  dataset: string,
): PropertyValue<Name>;
function followDown(
  property: PropertyName,
  value: PropertyValue<PropertyName>,
  ancestor: string,
  dataset: string,
): PropertyValue<PropertyName> {
  return property === "mountpoint" && typeof value !== "boolean" && typeof value !== "number"
    ? inheritedMountpoint(value, ancestor, dataset)
    : value;
}

/** A property's resolved value (`resolve`). */
export function propertyOf<Name extends PropertyName>(
  datasets: ReadonlyMap<string, FakeDataset>,
  dataset: string,
  property: Name,
): PropertyValue<Name> {
  return resolve(datasets, dataset, property).value;
}

/** A filesystem's mountpoint, null for none; a zvol has none. */
export function mountpointOf(datasets: ReadonlyMap<string, FakeDataset>, dataset: string): string | null {
  return datasets.get(dataset)?.type === "filesystem" ? propertyOf(datasets, dataset, "mountpoint") : null;
}

/** `getProperties`: a Zvol answers only compression and readOnly; a root's value if inherited is the default. */
export function propertiesOf(datasets: ReadonlyMap<string, FakeDataset>, dataset: string): DatasetProperties {
  const parent = parentOf(dataset);
  const reading = <Name extends PropertyName>(property: Name): PropertyReading<PropertyValue<Name>> => {
    const inheritable = property !== "quotaBytes" && property !== "reservationBytes";
    const valueIfInherited =
      parent === null || !inheritable
        ? defaultOf(property, dataset)
        : followDown(property, propertyOf(datasets, parent, property), parent, dataset);
    return { ...resolve(datasets, dataset, property), valueIfInherited };
  };
  const compression = reading("compression");
  const readOnly = reading("readOnly");
  if (datasets.get(dataset)?.type === "zvol") return { compression, readOnly };
  return {
    compression,
    readOnly,
    quotaBytes: reading("quotaBytes"),
    reservationBytes: reading("reservationBytes"),
    mountpoint: reading("mountpoint"),
    accessTime: reading("accessTime"),
  };
}

/** An own value after a change: the same when left out, none when inherited. */
const next = <Value>(current: Value | undefined, change: Value | "inherit" | undefined): Value | undefined =>
  change === undefined ? current : change === "inherit" ? undefined : change;

const size = (change: number | null | "inherit" | undefined) => (change === 0 ? null : change);

/** A dataset's own values with the changes made: a value set, an `"inherit"` dropped. A size of 0 is none, as in ZFS. */
export function withChanges(local: FakePropertyValues, changes: DatasetPropertyChanges): FakePropertyValues {
  return {
    compression: next(local.compression, changes.compression),
    readOnly: next(local.readOnly, changes.readOnly),
    quotaBytes: next(local.quotaBytes, size(changes.quotaBytes)),
    reservationBytes: next(local.reservationBytes, size(changes.reservationBytes)),
    mountpoint: next(local.mountpoint, changes.mountpoint),
    accessTime: next(local.accessTime, changes.accessTime),
  };
}

/** Whether a filesystem mounts by itself on import. */
export const mountsOnImport = (datasets: ReadonlyMap<string, FakeDataset>, dataset: string) =>
  datasets.get(dataset)?.canMount === "on" && mountpointOf(datasets, dataset) !== null;

export function failure(reason: ZfsFailureReason, message: string): ZfsOperationFailed {
  return new ZfsOperationFailed(reason, message);
}

/**
 * The in-memory ZFS host behind `FakeZfsHost`'s two views, so a pool exported through one is gone from the other.
 * Messages copy OpenZFS's own so `reason` classification matches the real adapters.
 */
export class FakeZfsState {
  readonly pools = new Map<string, FakePool>();
  readonly snapshots: FakeSnapshot[] = [];
  /** Clone dataset name to the `dataset@snapshot` it came from. */
  readonly clones = new Map<string, string>();
  zfsVersion: ZfsVersion = { major: 2, minor: 1, patch: 11, raw: "2.1.11-1" };
  readonly clock: () => number;
  private guidCounter = 1000;

  constructor(clock: () => number) {
    this.clock = clock;
  }

  addSnapshot({ dataset, name, createdAtEpochSeconds, usedBytes = 0, label = null, holds = [] }: FakeSnapshotSeed): void {
    const now = this.clock();
    this.snapshots.push({
      dataset,
      name,
      createdAtEpochSeconds: createdAtEpochSeconds ?? now,
      usedBytes,
      label,
      holds: new Map(holds.map((tag) => [tag, new Date(now * 1000).toUTCString()])),
    });
  }

  /** The clock's time, ISO 8601. */
  now(): string {
    return new Date(this.clock() * 1000).toISOString();
  }

  nextGuid(): string {
    return String(++this.guidCounter);
  }

  /** A resilver starting now, as `zpool attach` and `zpool replace` start one; a running scrub gives way to it. */
  startResilver(pool: FakePool): void {
    pool.scan = { kind: "resilver", state: "running", progress: 0, startedAt: this.now(), finishedAt: null, bytesRepaired: 0, errors: 0 };
  }

  /**
   * Ends a pool's running resilver, as ZFS does: the scan finished, and each old leaf being replaced detached, gone
   * from `members` and the status, the pool's devices and layout as they are without it.
   */
  finishResilver(pool: FakePool): void {
    if (pool.scan?.state !== "running" || pool.scan.kind !== "resilver") throw new Error(`No resilver runs on pool ${pool.name}.`);
    pool.scan = { ...pool.scan, state: "finished", progress: 1, finishedAt: this.now() };
    const [first] = pool.replacements;
    if (first === undefined) return;
    const old = new Set(pool.replacements.map((replacement) => replacement.oldVdevGuid));
    const detached = pool.members.filter((member) => old.has(member.vdevGuid));
    pool.members = pool.members.filter((member) => !old.has(member.vdevGuid));
    pool.devices = pool.devices.filter(
      (disk) => !detached.some((member) => member.disk === disk) || pool.members.some((member) => member.disk === disk),
    );
    pool.layout = first.layoutAfter;
    pool.replacements = [];
  }

  requireImportedPool(name: string): FakePool {
    const pool = this.pools.get(name);
    if (!pool?.imported) throw failure("not-found", `cannot open '${name}': no such pool`);
    return pool;
  }

  /** Refuses a write to an imported read-only pool as ZFS does, with its message (devices 0012). */
  refuseIfReadOnly(poolName: string, command: string): void {
    const pool = this.pools.get(poolName);
    if (pool?.imported === true && pool.readOnly) throw failure("read-only", `${command}: pool is read-only`);
  }

  findDataset(name: string): FakeDataset | undefined {
    const pool = this.pools.get(poolOf(name));
    return pool?.imported ? pool.datasets.get(name) : undefined;
  }

  snapshotsOf(pool: string): FakeSnapshot[] {
    return this.snapshots.filter((snapshot) => poolOf(snapshot.dataset) === pool);
  }

  /** The snapshot `dataset@name` of an imported pool. */
  findSnapshot(dataset: string, name: string): FakeSnapshot | undefined {
    if (!this.pools.get(poolOf(dataset))?.imported) return undefined;
    return this.snapshots.find((snapshot) => snapshot.dataset === dataset && snapshot.name === name);
  }
}
