import { constants, type Stats } from "node:fs";
import { lstat, open, readlink, type FileHandle } from "node:fs/promises";
import { join, sep } from "node:path";
import { errorCode } from "../errno.ts";
import { notAllowed, notFound } from "../failure.ts";

export type ExpectedKind = "file" | "directory";

export interface SafeOpenHooks {
  /** Runs between the `lstat` walk and the `open`: tests swap a component for a symlink here. */
  readonly beforeOpen?: (path: string) => void | Promise<void>;
}

export interface SafelyOpened {
  readonly handle: FileHandle;
  readonly stats: Stats;
}

const MAX_PATH_BYTES = 4096;

/** The schema checks this too; the helper checks again because everything below depends on it. */
export function assertSafeRelativePath(path: string): string[] {
  if (Buffer.byteLength(path) > MAX_PATH_BYTES) throw notAllowed("The path is too long.");
  if (path === "") return [];
  const components = path.split("/");
  for (const component of components) {
    if (component === "" || component === "." || component === ".." || component.includes("\0")) {
      throw notAllowed("The path is not a plain relative path.");
    }
  }
  return components;
}

/** Walks `components` below `root` with `lstat` and refuses a symlink anywhere, the last component included. */
async function walk(root: string, components: readonly string[], expected: ExpectedKind): Promise<string> {
  let current = root;
  for (const [index, component] of components.entries()) {
    current = join(current, component);
    let stats: Stats;
    try {
      stats = await lstat(current);
    } catch (error) {
      if (errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR") throw notFound("No such file or directory.");
      if (errorCode(error) === "EACCES") throw notAllowed("Permission denied.");
      throw error;
    }
    if (stats.isSymbolicLink()) throw notAllowed("A symbolic link is never followed.");
    const isLast = index === components.length - 1;
    if (!isLast && !stats.isDirectory()) throw notFound("No such file or directory.");
    if (isLast) assertKind(stats, expected);
  }
  return current;
}

function assertKind(stats: Stats, expected: ExpectedKind): void {
  if (expected === "file" && !stats.isFile()) throw notAllowed("Not a regular file.");
  if (expected === "directory" && !stats.isDirectory()) throw notAllowed("Not a directory.");
}

export function isInside(root: string, path: string): boolean {
  const prefix = root.endsWith(sep) ? root : root + sep;
  return path === root || path.startsWith(prefix);
}

/**
 * Opens a regular file or a directory below `root` (a real path) without ever following a symlink.
 * Three layers: an `lstat` walk, `O_NOFOLLOW | O_NONBLOCK` on the open (a FIFO swapped in cannot block), and
 * then `fstat` plus the descriptor's real path from `/proc/self/fd`, which closes a swap between the walk and
 * the open. The caller owns the returned handle.
 */
export async function openInside(
  root: string,
  components: readonly string[],
  expected: ExpectedKind,
  hooks: SafeOpenHooks = {},
): Promise<SafelyOpened> {
  const path = await walk(root, components, expected);
  await hooks.beforeOpen?.(path);
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (expected === "directory" ? constants.O_DIRECTORY : 0);
  let handle: FileHandle;
  try {
    handle = await open(path, flags);
  } catch (error) {
    const code = errorCode(error);
    if (code === "ENOENT") throw notFound("No such file or directory.");
    if (code === "ELOOP" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM" || code === "ENXIO") {
      throw notAllowed("The path cannot be opened.");
    }
    throw error;
  }
  try {
    const stats = await handle.stat();
    assertKind(stats, expected);
    const realPath = await readlink(`/proc/self/fd/${handle.fd}`);
    if (!isInside(root, realPath)) throw notAllowed("The path leaves the view.");
    return { handle, stats };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
