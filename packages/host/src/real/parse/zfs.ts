import type { CanMount, Dataset, DatasetType, DestroyCandidate } from "../../ports/fileSystem.ts";
import type { Snapshot, SnapshotHold, ZfsVersion } from "../../ports/zfs.ts";
import { parseCount, required, tabRows } from "./text.ts";

export const DATASET_TYPES = "filesystem,volume";
export const DATASET_COLUMNS = "name,type,mounted,mountpoint,canmount,encryption,used,available";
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

/** Parses `zfs list -Hp -r -t filesystem,volume -o name,type,mounted,mountpoint,canmount,encryption,used,available`. */
export function parseDatasets(output: string): Dataset[] {
  return tabRows(output, 8).map(([name, type, mounted, mountpoint, canMount, encryption, used, available]) => {
    const datasetType = parseDatasetType(required(type));
    const zvol = datasetType === "zvol";
    return {
      name: required(name),
      type: datasetType,
      // A zvol is never mounted and has no mountpoint or canmount: its columns are `-`.
      mounted: !zvol && mounted === "yes",
      mountpoint: zvol || mountpoint === "none" || mountpoint === "legacy" || mountpoint === "-" ? null : required(mountpoint),
      canMount: zvol ? null : parseCanMount(required(canMount)),
      encrypted: encryption !== "off" && encryption !== "-",
      usedBytes: parseCount(required(used)),
      availableBytes: parseCount(required(available)),
    };
  });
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
