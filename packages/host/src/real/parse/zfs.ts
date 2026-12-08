import {
  inheritedMountpoint,
  type CanMount,
  type Dataset,
  type DatasetProperties,
  type DatasetPropertyName,
  type DatasetType,
  type DestroyCandidate,
  type PropertyChangeEntry,
  type PropertyReading,
  type PropertySource,
} from "../../ports/fileSystem.ts";
import type { Snapshot, SnapshotHold, ZfsVersion } from "../../ports/zfs.ts";
import { parseCount, parseOnOff, required, tabRows } from "./text.ts";

export const DATASET_TYPES = "filesystem,volume";
export const DATASET_COLUMNS =
  "name,type,mounted,mountpoint,canmount,encryption,used,available,compression,quota,readonly,volsize,refreservation";
/** The columns of the listing that types a destroy's candidates (`destroyCandidateTypesArgv`). */
export const DESTROY_TYPE_COLUMNS = "name,type";
export const SNAPSHOT_COLUMNS = "name,creation,used,referenced,userrefs,notlost:label";

/** ZFS's `volume` is a Zvol (platform 0015). */
function parseDatasetType(text: string): DatasetType {
  if (text === "filesystem") return text;
  if (text === "volume") return "zvol";
  throw new Error(`Unknown dataset type: ${text}`);
}

function parseCanMount(text: string): CanMount {
  if (text === "on" || text === "off" || text === "noauto") return text;
  throw new Error(`Unknown canmount value: ${text}`);
}

/** A mountpoint: `none` and `legacy` are no path, and `-` is a zvol's. */
function parseMountpoint(text: string): string | null {
  return text === "none" || text === "legacy" || text === "-" ? null : text;
}

/** A `-p` quota or reservation: `0` is none, as is a zvol's `-`. */
function parseSize(text: string): number | null {
  if (text === "none") return null;
  const bytes = parseCount(text);
  return bytes === 0 ? null : bytes;
}

/**
 * Parses `zfs list -Hp -r -t filesystem,volume -o
 * name,type,mounted,mountpoint,canmount,encryption,used,available,compression,quota,readonly,volsize,refreservation`.
 */
export function parseDatasets(output: string): Dataset[] {
  return tabRows(output, 13).map(
    ([name, type, mounted, mountpoint, canMount, encryption, used, available, compression, quota, readonly, volsize, refreservation]) => {
      const datasetType = parseDatasetType(required(type));
      const zvol = datasetType === "zvol";
      const sizeBytes = zvol ? parseCount(required(volsize)) : null;
      return {
        name: required(name),
        type: datasetType,
        // A zvol is never mounted and has no mountpoint, canmount or quota: its columns are `-`.
        mounted: !zvol && mounted === "yes",
        mountpoint: zvol ? null : parseMountpoint(required(mountpoint)),
        canMount: zvol ? null : parseCanMount(required(canMount)),
        encrypted: encryption !== "off" && encryption !== "-",
        usedBytes: parseCount(required(used)),
        availableBytes: parseCount(required(available)),
        compression: required(compression),
        quotaBytes: zvol ? null : parseSize(required(quota)),
        readOnly: parseOnOff(required(readonly)),
        // A filesystem's `volsize` and `refreservation` columns are `-`; a thin zvol reserves less than its size.
        sizeBytes,
        sparse: sizeBytes === null ? null : parseCount(required(refreservation)) < sizeBytes,
      };
    },
  );
}

/** Each property's name in ZFS. */
export const ZFS_PROPERTY_NAMES: Readonly<Record<DatasetPropertyName, string>> = {
  compression: "compression",
  readOnly: "readonly",
  quotaBytes: "quota",
  reservationBytes: "reservation",
  mountpoint: "mountpoint",
  accessTime: "atime",
};

/** What `getPropertiesArgv` reads of each dataset: its type, then each property. */
const GET_PROPERTIES = ["type", ...Object.values(ZFS_PROPERTY_NAMES)].join(",");

const parentOf = (dataset: string): string | null => (dataset.includes("/") ? dataset.slice(0, dataset.lastIndexOf("/")) : null);

/**
 * One `zfs get` of the dataset and of its parent, whose values are what the dataset's would be if inherited; a pool's
 * root dataset has no parent, so only itself.
 */
export function getPropertiesArgv(name: string): string[] {
  const parent = parentOf(name);
  return ["zfs", "get", "-Hp", "-o", "name,property,value,source", GET_PROPERTIES, name, ...(parent === null ? [] : [parent])];
}

/** `zfs get -Hp -o value type <name>`: only the type, to check what applies before setting anything. */
export function datasetTypeArgv(name: string): string[] {
  return ["zfs", "get", "-Hp", "-o", "value", "type", name];
}

/** Parses the output of `datasetTypeArgv`. */
export function parseDatasetTypeValue(output: string): DatasetType {
  return parseDatasetType(output.trim());
}

/**
 * A `zfs get` source. A received value (`zfs receive`) and a temporary one (a mount option) are the dataset's own;
 * `-` (a property with no source, such as on an older pool) is a default.
 */
function parseSource(text: string): { source: PropertySource; inheritedFrom: string | null } {
  if (text === "local" || text === "received" || text === "temporary") return { source: "local", inheritedFrom: null };
  if (text === "default" || text === "-") return { source: "default", inheritedFrom: null };
  const inherited = /^inherited from (.+)$/.exec(text);
  if (inherited) return { source: "inherited", inheritedFrom: required(inherited[1]) };
  throw new Error(`Unknown property source: ${text}`);
}

interface GetCell {
  readonly value: string;
  readonly source: string;
}

/**
 * OpenZFS's default `compression`: `on` from 2.2, which turned compression on by default, `off` before. A pool's root
 * dataset inherits it, so `zfs get` can't tell it once the root has its own value.
 */
export function defaultCompression(version: ZfsVersion): string {
  return version.major > 2 || (version.major === 2 && version.minor >= 2) ? "on" : "off";
}

/**
 * Parses `getPropertiesArgv(name)`'s output: `name<TAB>property<TAB>value<TAB>source` lines of the dataset and of its
 * parent. A Zvol answers only `compression` and `readOnly`. `valueIfInherited` is the parent's value, the mountpoint
 * followed down to the dataset; on a pool's root dataset, OpenZFS's default, its compression `rootCompression`, the
 * host version's (`defaultCompression`), which only a root dataset needs. Quota and reservation are never inherited in
 * ZFS (`zfs inherit` refuses them), so theirs is none.
 */
export function parseProperties(output: string, name: string, rootCompression: string | null): DatasetProperties {
  const byDataset = new Map<string, Map<string, GetCell>>();
  for (const [dataset, property, value, source] of tabRows(output, 4)) {
    const cells = byDataset.get(required(dataset)) ?? new Map<string, GetCell>();
    cells.set(required(property), { value: required(value), source: required(source) });
    byDataset.set(required(dataset), cells);
  }
  const cellsOf = (dataset: string) => {
    const cells = byDataset.get(dataset);
    if (cells === undefined) throw new Error(`No properties of ${dataset} in: ${output.trim()}`);
    return (property: string): GetCell => {
      const cell = cells.get(property);
      if (cell === undefined) throw new Error(`No ${property} of ${dataset} in: ${output.trim()}`);
      return cell;
    };
  };
  const own = cellsOf(name);
  const parentName = parentOf(name);
  const parent = parentName === null ? null : cellsOf(parentName);
  const reading = <Value>(property: string, parse: (text: string) => Value, ifInherited: Value): PropertyReading<Value> => {
    const { value, source } = own(property);
    return { value: parse(value), ...parseSource(source), valueIfInherited: ifInherited };
  };
  // A root dataset's value if inherited is OpenZFS's default.
  const parentValue = <Value>(property: string, parse: (text: string) => Value, fallback: Value): Value =>
    parent === null ? fallback : parse(parent(property).value);

  const compressionIfInherited = parent === null ? rootCompression : parent("compression").value;
  if (compressionIfInherited === null) throw new Error(`Reading ${name}, a pool's root dataset, needs the default compression.`);
  const compression = reading("compression", (text) => text, compressionIfInherited);
  const readOnly = reading("readonly", parseOnOff, parentValue("readonly", parseOnOff, false));
  if (parseDatasetType(own("type").value) === "zvol") return { compression, readOnly };
  const mountpointIfInherited =
    parentName === null || parent === null
      ? `/${name}`
      : inheritedMountpoint(parseMountpoint(parent("mountpoint").value), parentName, name);
  return {
    compression,
    readOnly,
    quotaBytes: reading("quota", parseSize, null),
    reservationBytes: reading("reservation", parseSize, null),
    mountpoint: reading("mountpoint", parseMountpoint, mountpointIfInherited),
    accessTime: reading("atime", parseOnOff, parentValue("atime", parseOnOff, true)),
  };
}

/** Quota and reservation are never inherited in ZFS: dropping one sets it to none. */
const NOT_INHERITED: readonly DatasetPropertyName[] = ["quotaBytes", "reservationBytes"];

/** A value as `zfs set` takes it: `on`/`off`, `none` for null, whole bytes. */
function zfsValue(value: string | boolean | number | null): string {
  if (value === null) return "none";
  if (typeof value === "boolean") return value ? "on" : "off";
  return String(value);
}

/**
 * The `zfs set` assignments (`compression=lz4`) and the ZFS names to `zfs inherit` of checked changes. An `"inherit"`
 * of a quota or a reservation is an assignment of none.
 */
export function zfsPropertyChanges(entries: readonly PropertyChangeEntry[]): { assignments: string[]; inherits: string[] } {
  const assignments: string[] = [];
  const inherits: string[] = [];
  for (const [property, value] of entries) {
    const zfsName = ZFS_PROPERTY_NAMES[property];
    if (value !== "inherit") assignments.push(`${zfsName}=${zfsValue(value)}`);
    else if (NOT_INHERITED.includes(property)) assignments.push(`${zfsName}=none`);
    else inherits.push(zfsName);
  }
  return { assignments, inherits };
}

/** Parses `zfs list -Hp -t snapshot -r -o name,creation,used,referenced,userrefs,notlost:label -s creation`. */
export function parseSnapshots(output: string): Snapshot[] {
  return tabRows(output, 6).map(([fullName, creation, used, referenced, userrefs, label]) => {
    const at = required(fullName).lastIndexOf("@");
    if (at < 0) throw new Error(`Not a snapshot name: ${fullName}`);
    return {
      fullName: required(fullName),
      dataset: required(fullName).slice(0, at),
      name: required(fullName).slice(at + 1),
      createdAtEpochSeconds: parseCount(required(creation)),
      usedBytes: parseCount(required(used)),
      referencedBytes: parseCount(required(referenced)),
      holdCount: parseCount(required(userrefs)),
      label: label === "-" || label === "" ? null : required(label),
    };
  });
}

export interface DestroyPlan {
  readonly candidates: string[];
  readonly reclaimBytes: number;
}

/** Parses `zfs destroy -nvp`: `destroy<TAB>name` lines and one `reclaim<TAB>bytes` line. */
export function parseDestroyPlan(output: string): DestroyPlan {
  const candidates: string[] = [];
  let reclaimBytes = 0;
  for (const line of output.split("\n")) {
    const [kind, value] = line.split("\t");
    if (kind === "destroy" && value !== undefined) candidates.push(value);
    else if (kind === "reclaim" && value !== undefined) reclaimBytes += parseCount(value);
  }
  return { candidates, reclaimBytes };
}

/**
 * The listing that types what a recursive destroy of `name` takes: `zfs destroy -nvp` names each candidate but not
 * its type, so the filesystems and volumes below the target are listed first. A name with `@` is a snapshot.
 */
export function destroyCandidateTypesArgv(name: string): string[] {
  return ["zfs", "list", "-Hp", "-r", "-t", DATASET_TYPES, "-o", DESTROY_TYPE_COLUMNS, name];
}

export interface DatasetDestroyPlan {
  readonly candidates: DestroyCandidate[];
  readonly reclaimBytes: number;
}

/**
 * Parses `zfs destroy -r -nvp <name>` into typed candidates, with the output of `destroyCandidateTypesArgv(name)`
 * giving the type of each filesystem and volume. A name with `@` is a snapshot; one with `#` (a bookmark) is left
 * out. A dataset the listing doesn't have is refused: the tree changed between the two commands.
 */
export function parseDatasetDestroyPlan(planOutput: string, typesOutput: string): DatasetDestroyPlan {
  const types = new Map(tabRows(typesOutput, 2).map(([name, type]) => [required(name), parseDatasetType(required(type))]));
  const { candidates, reclaimBytes } = parseDestroyPlan(planOutput);
  return {
    candidates: candidates
      .filter((name) => !name.includes("#"))
      .map((name): DestroyCandidate => {
        if (name.includes("@")) return { name, type: "snapshot" };
        const type = types.get(name);
        if (type === undefined) throw new Error(`No type listed for destroy candidate ${name}`);
        return { name, type };
      }),
    reclaimBytes,
  };
}

/**
 * The `reclaim` of a combined `zfs destroy -nvp dataset@a,b,c`: the space all the names free together, which counts
 * the blocks adjacent snapshots share and so is more than the sum of their own reclaims.
 */
export function parseDestroyReclaim(output: string): number {
  const line = output.split("\n").find((candidate) => candidate.startsWith("reclaim\t"));
  if (line === undefined) throw new Error(`No reclaim line in: ${output.trim()}`);
  return parseCount(line.slice("reclaim\t".length));
}

/** Parses `zfs holds -H`: `name<TAB>tag<TAB>timestamp`. */
export function parseHolds(output: string): SnapshotHold[] {
  return tabRows(output, 3).map(([snapshot, tag, createdAt]) => ({
    snapshot: required(snapshot),
    tag: required(tag),
    createdAt: required(createdAt),
  }));
}

/** Parses the `zfs-<version>` line of `zfs version`. */
export function parseZfsVersion(output: string): ZfsVersion {
  const match = /^zfs-(\d+)\.(\d+)(?:\.(\d+))?(\S*)/m.exec(output);
  if (!match) throw new Error(`Cannot find the zfs version in: ${output.trim()}`);
  const [, major, minor, patch = "0", suffix = ""] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    raw: `${major}.${minor}.${patch}${suffix}`,
  };
}
