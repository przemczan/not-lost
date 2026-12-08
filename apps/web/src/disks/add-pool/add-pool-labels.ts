import type { PartitionRefusal, PoolAddition, PoolAdditionBlock, PoolAdditionSpace, PoolSpace, PoolSpaceBlock } from "@notlost/contracts";
import { formatSize } from "../format-bytes.ts";

/** The page's own steps; the progress of Create is its own list. */
export type AddPoolStep = "space" | "pool" | "create";

export const addPoolSteps: readonly AddPoolStep[] = ["space", "pool", "create"];

export const addPoolStepLabels: Record<AddPoolStep, string> = { space: "Space", pool: "Pool", create: "Create" };

/** Why Disk › Overview's Add a pool is disabled, read from the Disk's layout. */
export const addPoolDisabledTexts: Record<PoolSpaceBlock, string> = {
  "wrong-table": "Add a pool needs a GPT partition table, and this disk has an MBR table or none.",
  "whole-disk-pool": "A pool uses the whole disk, so there is no room for another.",
  "no-space": "No free space or empty partition is left on this disk.",
};

/** Why Add a pool can't start now: its title and what to do. */
const blockTexts: Record<PoolAdditionBlock, { readonly title: string; readonly text: string }> = {
  "not-found": { title: "The disk isn't plugged in", text: "Plug the disk in, then open Add a pool again." },
  "wrong-table": { title: "This disk has no GPT", text: addPoolDisabledTexts["wrong-table"] },
  "whole-disk-pool": { title: "A pool uses the whole disk", text: addPoolDisabledTexts["whole-disk-pool"] },
  "no-space": { title: "No space for a new pool", text: addPoolDisabledTexts["no-space"] },
  "run-active": { title: "A run is using this disk", text: "A pool on this disk is in a run. Add a pool once the run ends." },
  browsing: {
    title: "A pool on this disk is being browsed",
    text: "Close the browse session first: the disk's pools are exported for the Add.",
  },
  "scrub-running": {
    title: "A pool on this disk is being scrubbed",
    text: "Add a pool once the scrub ends, or stop it on the pool's page.",
  },
  resilvering: { title: "A pool on this disk is resilvering", text: "Add a pool once the resilver ends." },
  "read-only": { title: "A pool on this disk is open read-only", text: "Close it on the pool's page first." },
  busy: {
    title: "Something else is changing this disk",
    text: "Remove disk, a mirror disk change or another Add a pool holds the disk. Try again once it ends.",
  },
};

export const blockText = (block: PoolAdditionBlock) => blockTexts[block];

/** Why a Partition can't take a new Pool, naming what was found on it. */
export function refusalText(reason: PartitionRefusal, found: string | null): string {
  if (reason === "file-system") return found === null ? "Holds a file system" : `Holds a file system: ${found}`;
  if (reason === "pool-label") return found === null ? "Holds a pool" : `Holds the pool ${found}`;
  if (reason === "known-pool") {
    return found === null
      ? "Holds a destroyed pool this host still knows"
      : `Holds the destroyed pool ${found}, which this host still knows`;
  }
  return found === null ? "Holds data NotLost doesn't recognise" : `Holds data NotLost doesn't recognise: ${found}`;
}

/** A space's key in the Space step's RadioGroup. */
export const spaceKey = (space: PoolSpace): string =>
  space.kind === "free-space" ? `free-${space.startBytes}` : `partition-${space.number}`;

/** "Free space" or "Partition 3". */
export const spaceTitle = (space: PoolSpace): string => (space.kind === "free-space" ? "Free space" : `Partition ${space.number}`);

/** What a space is, after its size: "Empty", "Destroyed pool old-backup", or why it can't be used. */
export function spaceNote(space: PoolSpace): string {
  if (space.kind === "free-space") return "A new partition is written into it";
  if (space.kind === "empty-partition") return "Empty";
  if (space.kind === "destroyed-pool") return `Destroyed pool ${space.oldPool.name}: its label is cleared first`;
  return refusalText(space.reason, space.found);
}

/** The space an Add takes, as the Timeline and the Create step say it: "Free space · 500 GB", "Partition 3". */
export function additionSpaceLine(space: PoolAdditionSpace): string {
  if (space.kind !== "free-space") return `Partition ${space.number}`;
  return space.sizeBytes === "rest" ? "Free space · the rest" : `Free space · ${formatSize(space.sizeBytes)}`;
}

/** What the host does for an Add, in order. */
export type AdditionProgress = "export" | "partition" | "clear" | "create" | "reimport";

/** The progress steps of this Add: the export and the import again only when it exported Pools. */
export function progressSteps(addition: PoolAddition): { readonly key: AdditionProgress; readonly label: string }[] {
  const names = addition.exportedPools.map((pool) => pool.name).join(", ");
  const exported = addition.exportedPools.length > 0;
  return [
    ...(exported ? [{ key: "export" as const, label: `Exporting the disk's other pools: ${names}` }] : []),
    ...(addition.space.kind === "free-space" ? [{ key: "partition" as const, label: "Writing the partition" }] : []),
    ...(addition.space.kind === "destroyed-pool" ? [{ key: "clear" as const, label: "Clearing the destroyed pool's label" }] : []),
    { key: "create" as const, label: `Creating ${addition.poolName}` },
    ...(exported ? [{ key: "reimport" as const, label: `Importing ${names} again` }] : []),
  ];
}

/** The progress step the host works on now, from the step it stored last. */
export function currentProgress(addition: PoolAddition): AdditionProgress {
  switch (addition.step) {
    case "exporting":
      // Nothing has run yet: with no Pools to export, the first step this Add takes, so none shows as done.
      return progressSteps(addition)[0]?.key ?? "create";
    case "exported":
      if (addition.space.kind === "free-space") return "partition";
      return addition.space.kind === "destroyed-pool" ? "clear" : "create";
    case "partition-written":
    case "label-cleared":
      return "create";
    default:
      return addition.exportedPools.length > 0 ? "reimport" : "create";
  }
}
