import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  BROWSE_PAGE_SIZE,
  type BrowseEntry,
  type BrowseScope,
  type BrowseView,
  type FileEntry,
  type FileListingPage,
  type HelperResult,
  type NotDownloadableReason,
} from "@notlost/contracts";
import { escapedName } from "./display-name.ts";

/** A dataset below the path's own that holds the snapshot being viewed, with its path in the scope (browse 0006). */
export type InSnapshotBelow = FileListingPage["inSnapshotBelow"][number];

/** How the helper ended a listing, and where to go from a dataset without the snapshot. */
export interface ListingEnd {
  readonly truncated: boolean;
  readonly notInSnapshot: boolean;
  /** Empty unless `notInSnapshot`. */
  readonly inSnapshotBelow: readonly InSnapshotBelow[];
}

/** A folder as read once: its entries in the order the pages show them. */
export interface Listing extends ListingEnd {
  readonly entries: readonly BrowseEntry[];
}

export type Dataset = HelperResult<"zfs.listDatasets">["datasets"][number];

/** A dataset that can be a browse scope: a mounted filesystem with an absolute mountpoint, not `canmount=off`. */
export function isBrowsable(dataset: Dataset): dataset is Dataset & { readonly mountpoint: string } {
  return (
    dataset.type === "filesystem" &&
    dataset.mounted &&
    dataset.canMount !== "off" &&
    dataset.mountpoint !== null &&
    isAbsolute(dataset.mountpoint)
  );
}

/** A mounted dataset of the scope and where it sits in the view, as an `a/b` path: `""` for the scope's root. */
export interface PlacedDataset {
  readonly name: string;
  readonly path: string;
}

/**
 * The scope's root and every mounted filesystem below it by name, placed by their mountpoints: the same rule the helper
 * maps paths with (apps/helper `viewResolution.ts`). A dataset mounted outside the root's mountpoint isn't in the view.
 */
export function placeDatasets(datasets: readonly Dataset[], scope: Dataset & { readonly mountpoint: string }): PlacedDataset[] {
  const rootMountpoint = resolve(scope.mountpoint);
  const placed: PlacedDataset[] = [];
  for (const dataset of datasets) {
    const inScope = dataset.name === scope.name || dataset.name.startsWith(`${scope.name}/`);
    if (!inScope || !dataset.mounted || dataset.mountpoint === null || !isAbsolute(dataset.mountpoint)) continue;
    const relation = relative(rootMountpoint, resolve(dataset.mountpoint));
    if (relation === ".." || relation.startsWith(`..${sep}`) || isAbsolute(relation)) continue;
    placed.push({ name: dataset.name, path: relation.split(sep).join("/") });
  }
  return placed;
}

const partsOf = (path: string): string[] => (path === "" ? [] : path.split("/"));

/** The dataset a path is in: the deepest placed dataset whose path is a prefix of it, part by part. */
export function datasetAt(placed: readonly PlacedDataset[], path: string): string | undefined {
  const parts = partsOf(path);
  let deepest: { readonly name: string; readonly depth: number } | undefined;
  for (const dataset of placed) {
    const position = partsOf(dataset.path);
    const contains = position.length <= parts.length && position.every((part, index) => part === parts[index]);
    if (contains && (deepest === undefined || position.length > deepest.depth)) deepest = { name: dataset.name, depth: position.length };
  }
  return deepest?.name;
}

/** Where the scope's child datasets sit in the view, to tell a dataset from a plain folder. */
export function childDatasetPaths(placed: readonly PlacedDataset[]): ReadonlySet<string> {
  return new Set(placed.filter((dataset) => dataset.path !== "").map((dataset) => dataset.path));
}

/** The placed datasets strictly below `dataset` by name that are in `holding`, in the pool's order. */
export function datasetsBelow(placed: readonly PlacedDataset[], dataset: string, holding: ReadonlySet<string>): InSnapshotBelow[] {
  return placed
    .filter((candidate) => candidate.name.startsWith(`${dataset}/`) && holding.has(candidate.name))
    .map((candidate) => ({ dataset: candidate.name, path: candidate.path }));
}

const ERROR_CODES: Record<string, string> = { "Permission denied": "EACCES", "Input/output error": "EIO" };

/** The helper describes an unreadable entry in words ("Permission denied", "Cannot be read (ENOSPC)"); the API gives its code. */
function entryErrorCode(text: string): string {
  return ERROR_CODES[text] ?? /\((\w+)\)$/.exec(text)?.[1] ?? "unreadable";
}

/** Why an entry can't be downloaded, the first that applies in the contract's order; undefined when it can. */
function notDownloadableReason(entry: FileEntry): NotDownloadableReason | undefined {
  if (!entry.nameIsUtf8) return "not-utf8";
  if (entry.kind === "symlink") return "symlink";
  if (entry.kind === "special") return "special";
  if (entry.error !== null) return "unreadable";
  if (entry.kind !== "file") return "not-a-file";
  return undefined;
}

function displayNameOf(entry: FileEntry): string {
  if (entry.nameIsUtf8 || entry.nameBase64 === null) return entry.name;
  return escapedName(Buffer.from(entry.nameBase64, "base64"));
}

export function childPath(path: string, name: string): string {
  return path === "" ? name : `${path}/${name}`;
}

/** A helper entry as the API shows it; `datasetPaths` tells a child dataset from a plain folder. */
export function toBrowseEntry(entry: FileEntry, folder: string, datasetPaths: ReadonlySet<string>): BrowseEntry {
  const isDataset = entry.kind === "directory" && datasetPaths.has(childPath(folder, entry.name));
  const reason = notDownloadableReason(entry);
  return {
    name: entry.name,
    displayName: displayNameOf(entry),
    type: isDataset ? "dataset" : entry.kind,
    sizeBytes: entry.kind === "file" && entry.error === null ? entry.size : null,
    modifiedAt: entry.modifiedAt,
    ...(entry.kind === "symlink" && entry.linkTarget !== null ? { linkTarget: entry.linkTarget } : {}),
    ...(entry.error === null ? {} : { error: { code: entryErrorCode(entry.error) } }),
    downloadable: reason === undefined,
    ...(reason === undefined ? {} : { reason }),
  };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const isFolder = (entry: BrowseEntry): boolean => entry.type === "directory" || entry.type === "dataset";

const byCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Folders and datasets first, then by name as people read it (`file2` before `file10`); ties by the exact name. */
export function compareEntries(a: BrowseEntry, b: BrowseEntry): number {
  const folders = Number(isFolder(b)) - Number(isFolder(a));
  if (folders !== 0) return folders;
  return collator.compare(a.name, b.name) || byCodeUnits(a.name, b.name) || byCodeUnits(a.displayName, b.displayName);
}

/** A complete folder is sorted; a truncated one keeps the disk's order, as sorting part of it would mislead (browse 0004). */
export function toListing(entries: readonly BrowseEntry[], end: ListingEnd): Listing {
  return { entries: end.truncated ? entries : entries.toSorted(compareEntries), ...end };
}

/** One page of a listing. A page past the end is empty, with the real page count. */
export function pageOf(listing: Listing, scope: BrowseScope, view: BrowseView, path: string, page: number): FileListingPage {
  const total = listing.entries.length;
  const start = (page - 1) * BROWSE_PAGE_SIZE;
  return {
    scope,
    view,
    path,
    entries: listing.entries.slice(start, start + BROWSE_PAGE_SIZE),
    page,
    pageCount: Math.max(1, Math.ceil(total / BROWSE_PAGE_SIZE)),
    total,
    truncated: listing.truncated,
    notInSnapshot: listing.notInSnapshot,
    inSnapshotBelow: [...listing.inSnapshotBelow],
  };
}

/** The cache key of a folder in a scope and a view. */
export function listingKey(scope: BrowseScope, view: BrowseView, path: string): string {
  return JSON.stringify([scope.dataset, view.snapshot ?? null, path]);
}
