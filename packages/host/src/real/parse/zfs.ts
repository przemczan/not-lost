import type { CanMount, Dataset, Snapshot, SnapshotHold, ZfsVersion } from "../../ports/zfs.ts";
import { parseCount, required, tabRows } from "./text.ts";

export const DATASET_COLUMNS = "name,mounted,mountpoint,canmount,encryption";
export const SNAPSHOT_COLUMNS = "name,creation,used,referenced,userrefs,notlost:label";

function parseCanMount(text: string): CanMount {
  if (text === "on" || text === "off" || text === "noauto") return text;
  throw new Error(`Unknown canmount value: ${text}`);
}

/** Parses `zfs list -Hp -r -t filesystem -o name,mounted,mountpoint,canmount,encryption`. */
export function parseDatasets(output: string): Dataset[] {
  return tabRows(output, 5).map(([name, mounted, mountpoint, canMount, encryption]) => ({
    name: required(name),
    mounted: mounted === "yes",
    mountpoint: mountpoint === "none" || mountpoint === "legacy" || mountpoint === "-" ? null : required(mountpoint),
    canMount: parseCanMount(required(canMount)),
    encrypted: encryption !== "off" && encryption !== "-",
  }));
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
 * The `reclaim` of a combined `zfs destroy -nvp -r pool@a,b,c`: the space all the names free together, which counts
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
