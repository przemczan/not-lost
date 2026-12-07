import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  BROWSE_PAGE_SIZE,
  type BrowseEntry,
  type BrowseView,
  type FileEntry,
  type FileListingPage,
  type HelperResult,
  type NotDownloadableReason,
} from "@notlost/contracts";
import { escapedName } from "./display-name.ts";

/** A folder as read once: its entries in the order the pages show them. */
export interface Listing {
  readonly entries: readonly BrowseEntry[];
  readonly truncated: boolean;
  readonly notInSnapshot: boolean;
}

type Dataset = HelperResult<"zfs.listDatasets">["datasets"][number];

/**
 * Where each mounted child dataset sits in the view, as `a/b` paths: the same rule the helper maps paths with
 * (apps/helper `viewResolution.ts`). A dataset mounted outside the root dataset's mountpoint isn't browsable.
 */
export function childDatasetPaths(datasets: readonly Dataset[], pool: string): ReadonlySet<string> {
  const browsable = datasets.filter((dataset) => dataset.mounted && dataset.mountpoint !== null && isAbsolute(dataset.mountpoint));
  const rootMountpoint = browsable.find((dataset) => dataset.name === pool)?.mountpoint;
  const paths = new Set<string>();
  if (rootMountpoint == null) return paths;
  for (const dataset of browsable) {
    const relation = relative(resolve(rootMountpoint), resolve(dataset.mountpoint ?? ""));
    if (relation === "" || relation === ".." || relation.startsWith(`..${sep}`) || isAbsolute(relation)) continue;
    paths.add(relation.split(sep).join("/"));
  }
  return paths;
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
export function toListing(entries: readonly BrowseEntry[], truncated: boolean, notInSnapshot: boolean): Listing {
  return { entries: truncated ? entries : entries.toSorted(compareEntries), truncated, notInSnapshot };
}

/** One page of a listing. A page past the end is empty, with the real page count. */
export function pageOf(listing: Listing, view: BrowseView, path: string, page: number): FileListingPage {
  const total = listing.entries.length;
  const start = (page - 1) * BROWSE_PAGE_SIZE;
  return {
    view,
    path,
    entries: listing.entries.slice(start, start + BROWSE_PAGE_SIZE),
    page,
    pageCount: Math.max(1, Math.ceil(total / BROWSE_PAGE_SIZE)),
    total,
    truncated: listing.truncated,
    notInSnapshot: listing.notInSnapshot,
  };
}

/** The cache key of a folder in a view. */
export function listingKey(view: BrowseView, path: string): string {
  return JSON.stringify([view.snapshot ?? null, path]);
}
