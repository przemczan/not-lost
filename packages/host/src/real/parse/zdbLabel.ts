import type { DeviceLabelState, PoolLayout } from "../../ports/fileSystem.ts";

/** One vdev of a label's `vdev_tree`: the top-level vdev that holds the device read, and its children. */
export interface LabelVdev {
  /** ZFS's own word: `disk`, `file`, `mirror`, `raidz`, `draid`, `replacing`, `spare`, `hole` and the like. */
  readonly type: string;
  readonly guid: string;
  /** The path ZFS last opened it by; may be stale. Null when the label has none. */
  readonly path: string | null;
  /** Null for a vdev that is not a leaf. */
  readonly wholeDisk: boolean | null;
  readonly isLog: boolean;
  readonly children: readonly LabelVdev[];
}

/** The parts of one device's ZFS label NotLost reads (`zdb -l <device>`). */
export interface ZfsLabel {
  readonly poolName: string;
  /** Decimal text, as a pool GUID. */
  readonly poolGuid: string;
  /** The label's own pool `state:`: 0 active, 1 exported, 2 destroyed; any other, or none, `other`. */
  readonly state: DeviceLabelState;
  /** The GUID of the leaf vdev the label is on. */
  readonly vdevGuid: string;
  /** How many top-level vdevs the pool has, log devices included; cache and spare devices are not counted. */
  readonly vdevChildren: number;
  /** The top-level vdev holding this device. */
  readonly topLevel: LabelVdev;
  /** The leaf's own `whole_disk`. */
  readonly wholeDisk: boolean;
}

interface Node {
  readonly values: Map<string, string>;
  readonly nodes: Map<string, Node>;
}

const emptyNode = (): Node => ({ values: new Map(), nodes: new Map() });

/** The label blocks of `zdb -l`: the lines below each `LABEL n` heading, up to the next heading or the end. */
function labelBlocks(output: string): string[][] {
  const blocks: string[][] = [];
  for (const line of output.split("\n")) {
    if (/^\s*LABEL \d+/.test(line)) blocks.push([]);
    else if (!/^-+$/.test(line.trim())) blocks.at(-1)?.push(line);
  }
  return blocks;
}

/**
 * The label as a tree by indentation: `key: value` lines are values, a `key:` line alone opens a nested list such as
 * `vdev_tree:` or `children[0]:`. Lines without `: ` (the feature names under `features_for_read:`, `labels = 0 1 2 3`)
 * carry nothing NotLost reads.
 */
function parseTree(lines: readonly string[]): Node {
  const root = emptyNode();
  const stack: { indent: number; node: Node }[] = [{ indent: -1, node: root }];
  for (const line of lines) {
    if (line.trim() === "") continue;
    const indent = line.length - line.trimStart().length;
    while ((stack.at(-1)?.indent ?? -1) >= indent) stack.pop();
    const parent = stack.at(-1)?.node ?? root;
    const text = line.trim();
    const opener = /^([\w[\]]+):$/.exec(text);
    if (opener) {
      const node = emptyNode();
      parent.nodes.set(opener[1] ?? "", node);
      stack.push({ indent, node });
      continue;
    }
    const pair = /^([\w[\]]+): (.*)$/.exec(text);
    if (pair) parent.values.set(pair[1] ?? "", unquote(pair[2] ?? ""));
  }
  return root;
}

function unquote(value: string): string {
  return value.length >= 2 && value.startsWith("'") && value.endsWith("'") ? value.slice(1, -1) : value;
}

function flag(node: Node, key: string): boolean | null {
  const value = node.values.get(key);
  return value === undefined ? null : value !== "0";
}

function toVdev(node: Node): LabelVdev {
  const children = [...node.nodes]
    .flatMap(([key, child]) => {
      const index = /^children\[(\d+)\]$/.exec(key)?.[1];
      return index === undefined ? [] : [{ index: Number(index), child }];
    })
    .toSorted((a, b) => a.index - b.index)
    .map(({ child }) => toVdev(child));
  return {
    type: node.values.get("type") ?? "",
    guid: node.values.get("guid") ?? "",
    path: node.values.get("path") ?? null,
    wholeDisk: flag(node, "whole_disk"),
    isLog: flag(node, "is_log") ?? false,
    children,
  };
}

function findVdev(vdev: LabelVdev, guid: string): LabelVdev | undefined {
  if (vdev.guid === guid) return vdev;
  for (const child of vdev.children) {
    const found = findVdev(child, guid);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Parses `zdb -l <device>`: the first label it prints that names a pool. OpenZFS 2 prints identical labels once,
 * followed by `labels = 0 1 2 3`, and a damaged one as its own block with `failed to unpack label n`; older versions
 * print each. Null when no label names a pool, such as `failed to unpack label` for each, or the label of a spare or
 * cache device.
 */
export function parseZdbLabel(output: string): ZfsLabel | null {
  for (const block of labelBlocks(output)) {
    const label = labelOf(parseTree(block));
    if (label !== null) return label;
  }
  return null;
}

/** ZFS's `pool_state_t` values NotLost tells apart; a spare, a cache device and the rest are `other`. */
const LABEL_STATES: Partial<Record<string, DeviceLabelState>> = { "0": "active", "1": "exported", "2": "destroyed" };

function labelOf(tree: Node): ZfsLabel | null {
  const poolGuid = tree.values.get("pool_guid");
  const vdevGuid = tree.values.get("guid");
  const vdevTree = tree.nodes.get("vdev_tree");
  if (poolGuid === undefined || vdevGuid === undefined || vdevTree === undefined) return null;
  if (!/^\d+$/.test(poolGuid) || !/^\d+$/.test(vdevGuid)) return null;
  const topLevel = toVdev(vdevTree);
  const vdevChildren = Number(tree.values.get("vdev_children") ?? "1");
  return {
    poolName: tree.values.get("name") ?? "",
    poolGuid,
    state: LABEL_STATES[tree.values.get("state") ?? ""] ?? "other",
    vdevGuid,
    vdevChildren: Number.isSafeInteger(vdevChildren) ? vdevChildren : 0,
    topLevel,
    wholeDisk: findVdev(topLevel, vdevGuid)?.wholeDisk ?? false,
  };
}

const LEAF_TYPES = new Set(["disk", "file"]);

const isLeaf = (vdev: LabelVdev) => LEAF_TYPES.has(vdev.type) && vdev.children.length === 0;

/** A side of a mirror: a leaf, or a `replacing` vdev of two leaves or more while `zpool replace` resilvers onto one. */
const isMirrorSide = (vdev: LabelVdev) =>
  isLeaf(vdev) || (vdev.type === "replacing" && vdev.children.length >= 2 && vdev.children.every(isLeaf));

/**
 * The layout a label shows (devices 0006). One top-level vdev that is a leaf: `single`. One top-level vdev that is a
 * mirror of exactly two sides, each a leaf or a `replacing` vdev of leaves (a side being replaced, platform 0015):
 * `mirror`. Anything else, and a pool with log, cache or spare devices (`hasAuxiliaryVdevs`, read from the pool's
 * `config:` tree, since a data device's label doesn't name them): `other`. Whether the sides of a mirror are on
 * different disks is the caller's to check.
 */
export function layoutFromLabel(label: ZfsLabel, { hasAuxiliaryVdevs }: { readonly hasAuxiliaryVdevs: boolean }): PoolLayout {
  const top = label.topLevel;
  if (hasAuxiliaryVdevs || label.vdevChildren !== 1 || top.isLog) return "other";
  if (isLeaf(top)) return "single";
  if (top.type === "mirror" && top.children.length === 2 && top.children.every(isMirrorSide)) return "mirror";
  return "other";
}

function hasGuid(vdev: LabelVdev, guids: ReadonlySet<string>): boolean {
  return guids.has(vdev.guid) || vdev.children.some((child) => hasGuid(child, guids));
}

/**
 * The children of a label's top-level mirror that have no device present, by vdev GUID (devices 0007): a present
 * leaf's label lists every child of its top-level vdev, a missing one too. `present` are the vdev GUIDs of the leaves
 * whose labels were read; a child that is not a leaf (`replacing`, `spare`) is present when any leaf below it is.
 * Empty when the top-level vdev is not a mirror, whatever the layout.
 */
export function absentMirrorChildren(label: ZfsLabel, present: ReadonlySet<string>): string[] {
  if (label.topLevel.type !== "mirror") return [];
  return label.topLevel.children.filter((child) => !hasGuid(child, present)).map((child) => child.guid);
}
