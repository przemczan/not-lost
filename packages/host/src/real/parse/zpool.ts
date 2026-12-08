import type { ImportablePool, ImportedPool } from "../../ports/fileSystem.ts";
import { parseCount, parseOnOff, required, tabRows } from "./text.ts";

const VDEV_LINE = /^\t(\s*)(\S.*?)\s+(ONLINE|DEGRADED|FAULTED|OFFLINE|UNAVAIL|REMOVED|AVAIL|INUSE)\b(.*)$/;

/** One row of the config tree: its indent, its name as printed, its state, and what follows the state (counts, notes). */
export interface VdevRow {
  readonly depth: number;
  readonly name: string;
  readonly state: string;
  readonly rest: string;
  /**
   * A leaf's side of the `replacing-N` vdev it is in: `"old"` for its first child, the leaf leaving, `"new"` for a
   * later one; `null` outside one. Read by name, so a `-g` tree, which names that vdev by its GUID, gives `null`.
   */
  readonly replacing: "old" | "new" | null;
}

const REPLACING_VDEV = /^replacing-\d+$/;

/**
 * The leaf rows of the config tree that `zpool import` and `zpool status` print after `config:`, in order. The pool
 * itself, groups such as `mirror-0` and `replacing-1`, and the `logs` or `spares` headings are not leaves.
 */
export function parseLeafRows(text: string): VdevRow[] {
  const afterConfig = text.split(/^\s*config:.*$/m)[1] ?? "";
  const rows = afterConfig.split("\n").flatMap((line) => {
    const match = VDEV_LINE.exec(line);
    return match ? [{ depth: (match[1] ?? "").length, name: match[2] ?? "", state: match[3] ?? "", rest: match[4] ?? "" }] : [];
  });
  // The rows above the current one, each with how many children it has had so far.
  const ancestors: { depth: number; name: string; children: number }[] = [];
  const leaves: VdevRow[] = [];
  for (const [index, row] of rows.entries()) {
    while ((ancestors.at(-1)?.depth ?? -1) >= row.depth) ancestors.pop();
    const parent = ancestors.at(-1);
    const position = parent === undefined ? 0 : parent.children++;
    ancestors.push({ depth: row.depth, name: row.name, children: 0 });
    if (row.depth === 0 || (rows[index + 1]?.depth ?? 0) > row.depth) continue;
    const replacing = parent !== undefined && REPLACING_VDEV.test(parent.name) ? (position === 0 ? "old" : "new") : null;
    leaves.push({ ...row, replacing });
  }
  return leaves;
}

/**
 * The leaf vdevs of the config tree, as printed: a name such as `sdb1` or, with `status -P`, a path.
 */
export function parseLeafVdevs(text: string): string[] {
  return parseLeafRows(text).map((row) => row.name);
}

const AUXILIARY_HEADING = /^\t(logs|cache|spares|special|dedup)\s*$/m;

/**
 * Whether the config tree has log, cache, spare, special or dedup devices, each under its own heading. A data device's
 * ZFS label doesn't name cache or spare devices, so the layout needs this from the tree.
 */
export function hasAuxiliaryVdevs(text: string): boolean {
  return AUXILIARY_HEADING.test(text.split(/^\s*config:.*$/m)[1] ?? "");
}

/** The per-pool blocks of `zpool import` or `zpool status`, each starting at its `pool:` line. */
function poolBlocks(output: string): string[] {
  return output.split(/^(?=\s*pool:\s)/m).filter((block) => /^\s*pool:\s/.test(block));
}

function poolNameOf(block: string): string | undefined {
  return /^\s*pool:\s*(.+?)\s*$/m.exec(block)?.[1];
}

/** What the config tree tells of a pool: its leaf vdevs as printed, and whether it has auxiliary ones. */
export interface ParsedPoolTree {
  readonly vdevs: string[];
  readonly hasAuxiliaryVdevs: boolean;
}

function poolTree(block: string): ParsedPoolTree {
  return { vdevs: parseLeafVdevs(block), hasAuxiliaryVdevs: hasAuxiliaryVdevs(block) };
}

export type ParsedImportablePool = Omit<ImportablePool, "devices" | "layout" | "members" | "absentMembers"> & ParsedPoolTree;

/**
 * Parses the text of `zpool import` (no pool argument). `vdevs` are the leaf names as printed; the adapter resolves them
 * to `devices`, and reads their labels for `layout` and `members`.
 */
export function parseImportablePools(output: string): ParsedImportablePool[] {
  return poolBlocks(output).map((block) => {
    const name = poolNameOf(block);
    const guid = /^\s*id:\s*(\d+)\s*$/m.exec(block)?.[1];
    const state = /^\s*state:\s*(\S+)/m.exec(block)?.[1];
    if (name === undefined || guid === undefined || state === undefined) throw new Error(`Cannot parse zpool import block:\n${block}`);
    return { name, guid, state, heldElsewhere: /last accessed by another system/i.test(block), ...poolTree(block) };
  });
}

/**
 * Parses `zpool status -P -L` of every imported pool (no pool argument): the leaf vdev paths of each pool, and whether
 * it has auxiliary vdevs, by its name.
 */
export function parsePoolStatusVdevs(output: string): Map<string, ParsedPoolTree> {
  return new Map(
    poolBlocks(output).flatMap((block) => {
      const name = poolNameOf(block);
      return name === undefined ? [] : [[name, poolTree(block)] as const];
    }),
  );
}

export const ZPOOL_LIST_COLUMNS = "name,guid,size,allocated,free,health,readonly";

/** Parses `zpool list -Hp -o name,guid,size,allocated,free,health,readonly`. */
export function parseImportedPools(output: string): Omit<ImportedPool, "devices" | "layout" | "members" | "absentMembers">[] {
  return tabRows(output, 7).map(([name, guid, size, allocated, free, health, readOnly]) => ({
    name: required(name),
    guid: required(guid),
    sizeBytes: parseCount(required(size)),
    allocatedBytes: parseCount(required(allocated)),
    freeBytes: parseCount(required(free)),
    health: required(health),
    readOnly: parseOnOff(required(readOnly)),
  }));
}
