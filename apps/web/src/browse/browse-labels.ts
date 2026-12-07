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

/** The path of an entry of the folder at `path` (`""` is the pool's root). */
export const childPath = (path: string, name: string) => (path === "" ? name : `${path}/${name}`);

/** The folders of a path from the pool's root, each with its own path: "a/b" is a, then a/b. */
export function pathCrumbs(path: string): { name: string; path: string }[] {
  if (path === "") return [];
  const names = path.split("/");
  return names.map((name, index) => ({ name, path: names.slice(0, index + 1).join("/") }));
}
