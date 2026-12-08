import type { BrowseEntry, BrowseEntryType, NotDownloadableReason } from "@notlost/contracts";
import type { IconName } from "@notlost/design-system";

/** Datasets show as folders: the pool's layout is not the user's concern while browsing. */
export const entryTypeLabels: Record<BrowseEntryType, string> = {
  file: "File",
  directory: "Folder",
  dataset: "Folder",
  symlink: "Symbolic link",
  special: "Special file",
};

export const entryTypeIcons: Record<BrowseEntryType, IconName> = {
  file: "file",
  directory: "folder",
  dataset: "folder",
  symlink: "link",
  special: "file",
};

/** What the disabled Download button says, one line per reason. */
export const notDownloadableMessages: Record<NotDownloadableReason, string> = {
  "not-utf8": "Its name isn't valid UTF-8, so it can't be downloaded.",
  symlink: "Symbolic links are never followed, so they can't be downloaded.",
  special: "Special files, such as devices and sockets, can't be downloaded.",
  unreadable: "It couldn't be read.",
  "not-a-file": "Only files can be downloaded.",
};

export const isFolder = (entry: BrowseEntry) => entry.type === "directory" || entry.type === "dataset";

/** A folder opens unless its name isn't UTF-8: such a path can't be written in a request. */
export const opens = (entry: BrowseEntry) => isFolder(entry) && entry.reason !== "not-utf8";

/** The path of an entry of the folder at `path` (`""` is the scope's root). */
export const childPath = (path: string, name: string) => (path === "" ? name : `${path}/${name}`);

/** The folders of a path from the scope's root, each with its own path: "a/b" is a, then a/b. */
export function pathCrumbs(path: string): { name: string; path: string }[] {
  if (path === "") return [];
  const names = path.split("/");
  return names.map((name, index) => ({ name, path: names.slice(0, index + 1).join("/") }));
}

/**
 * How a dataset is named on screen: its path below the pool, or the pool's name for the root dataset. Lists of
 * datasets have no indentation, so the path shows where each one is.
 */
export function datasetLabel(name: string): string {
  const slash = name.indexOf("/");
  return slash === -1 ? name : name.slice(slash + 1);
}

/** The codes a dataset scope answers when the dataset itself can't be browsed: Show the whole pool is the way on. */
export const datasetErrors: Partial<Record<string, { title: string; message: (dataset: string) => string }>> = {
  "dataset-not-found": {
    title: "The dataset is gone",
    message: (dataset) => `The pool has no dataset named ${dataset}: it may have been renamed or destroyed.`,
  },
  "not-browsable": {
    title: "The dataset can't be browsed",
    message: (dataset) => `${dataset} isn't a mounted filesystem now: only mounted, unencrypted filesystems can be browsed.`,
  },
};
