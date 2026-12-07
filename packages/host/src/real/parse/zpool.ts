import type { ImportablePool, ImportedPool } from "../../ports/zfs.ts";
import { parseCount, required, tabRows } from "./text.ts";

/** Parses the text of `zpool import` (no pool argument). */
export function parseImportablePools(output: string): ImportablePool[] {
  const blocks = output.split(/^(?=\s*pool:\s)/m).filter((block) => /^\s*pool:\s/.test(block));
  return blocks.map((block) => {
    const name = /^\s*pool:\s*(.+?)\s*$/m.exec(block)?.[1];
    const guid = /^\s*id:\s*(\d+)\s*$/m.exec(block)?.[1];
    const state = /^\s*state:\s*(\S+)/m.exec(block)?.[1];
    if (name === undefined || guid === undefined || state === undefined) throw new Error(`Cannot parse zpool import block:\n${block}`);
    return { name, guid, state, heldElsewhere: /last accessed by another system/i.test(block) };
  });
}

export const ZPOOL_LIST_COLUMNS = "name,guid,size,allocated,free,health";

/** Parses `zpool list -Hp -o name,guid,size,allocated,free,health`. */
export function parseImportedPools(output: string): ImportedPool[] {
  return tabRows(output, 6).map(([name, guid, size, allocated, free, health]) => ({
    name: required(name),
    guid: required(guid),
    sizeBytes: parseCount(required(size)),
    allocatedBytes: parseCount(required(allocated)),
    freeBytes: parseCount(required(free)),
    health: required(health),
  }));
}
