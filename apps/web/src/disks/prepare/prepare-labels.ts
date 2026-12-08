import {
  newPoolNameSchema,
  type DiskPreparation,
  type LayoutSummary,
  type PreparationBlock,
  type PreparationPool,
  type PreparationStep,
} from "@notlost/contracts";
import { formatSize } from "../format-bytes.ts";

export const stepLabels: Record<PreparationStep, string> = {
  pick: "Pick a disk",
  wipe: "Wipe",
  partitions: "Partitions",
  pools: "Pools",
  add: "Add disk",
};

export const steps: readonly PreparationStep[] = ["pick", "wipe", "partitions", "pools", "add"];

export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The disk as Prepare names it, and as the wipe's phrase is: its model, else its USB product name. */
export function diskName(disk: { readonly model: string | null; readonly product: string }): string {
  return disk.model ?? (disk.product.trim() || "USB disk");
}

/** "WD Elements 25A3 · 4.0 TB", the page's description once a disk is picked. */
export function diskLine(disk: { readonly model: string | null; readonly product: string; readonly sizeBytes: number | null }): string {
  return disk.sizeBytes === null ? diskName(disk) : `${diskName(disk)} · ${formatSize(disk.sizeBytes)}`;
}

/** What `disk.readLayout` found: "Empty", "2 partitions: ext4, ntfs", "1 ZFS pool: old-backup". */
export function layoutLine(layout: LayoutSummary | null): string {
  if (layout === null) return "What is on it couldn't be read";
  if (layout.empty) return "Empty";
  const parts: string[] = [];
  if (layout.partitions > 0 || layout.fileSystems.length > 0) {
    const kinds = layout.fileSystems.length === 0 ? "" : `: ${layout.fileSystems.join(", ")}`;
    parts.push(layout.partitions > 0 ? `${plural(layout.partitions, "partition")}${kinds}` : `File system${kinds}`);
  }
  if (layout.pools.length > 0) parts.push(`${plural(layout.pools.length, "ZFS pool")}: ${layout.pools.join(", ")}`);
  return parts.length === 0 ? "Signatures of an old layout" : parts.join(" · ");
}

/** Why a disk can't be picked: "Added as Backup A", "In use: mounted at /media/usb", "Holds the system". */
export function blockLine(block: PreparationBlock): string {
  if (block.reason === "added") return `Added as ${block.label}`;
  if (block.reason === "target-in-use") return `In use: ${block.message}`;
  return "Holds the system";
}

/** "Wiped · 2 partitions and 1 pool removed", or "Wiped" when this preparation didn't record what went. */
export function wipedLine(wiped: DiskPreparation["wiped"]): string {
  if (wiped === null) return "Wiped";
  if (wiped.partitions === 0 && wiped.pools.length === 0) return "Wiped · it was empty";
  return `Wiped · ${plural(wiped.partitions, "partition")} and ${plural(wiped.pools.length, "pool")} removed`;
}

/** "Whole disk" or "Partition 2". */
export function placeLabel(partition: PreparationPool["partition"]): string {
  return partition === "whole" ? "Whole disk" : `Partition ${partition}`;
}

export const poolStatusLabels: Record<PreparationPool["status"], string> = {
  waiting: "Waiting",
  creating: "Creating",
  created: "Created",
  failed: "Failed",
};

/**
 * What is wrong with a new Pool's name, as it is typed: the ZFS rules, a pool imported or importable on this host, or
 * another row's name. Null when it is fine; an empty name is checked only on Create pools.
 */
export function poolNameProblem(name: string, taken: readonly string[], others: readonly string[]): string | null {
  if (name === "") return null;
  const parsed = newPoolNameSchema.safeParse(name);
  if (!parsed.success) {
    if (name.length > 128) return "Use 128 characters at most.";
    if (/^[A-Za-z][A-Za-z0-9_.:-]*$/.test(name)) return "ZFS keeps this name for itself. Choose another.";
    return "Start with a letter, then use letters, digits, _ . : and - only.";
  }
  if (taken.includes(name)) return `A pool called ${name} is already on this host.`;
  if (others.includes(name)) return "Another pool here has this name.";
  return null;
}
