import type { Dirent, Stats } from "node:fs";
import { lstat, readlink } from "node:fs/promises";
import type { FileEntry } from "@notlost/contracts";
import { errorCode } from "../errno.ts";

export interface EntryReaders {
  readonly lstat: (path: Buffer | string) => Promise<Stats>;
  readonly readlink: (path: Buffer | string) => Promise<string>;
}

export const realReaders: EntryReaders = { lstat: (path) => lstat(path), readlink: (path) => readlink(path, "utf8") };

type EntryKind = FileEntry["kind"];

const ERROR_TEXT: Record<string, string> = { EACCES: "Permission denied", EIO: "Input/output error" };

export function kindOfStats(stats: Stats): EntryKind {
  if (stats.isFile()) return "file";
  if (stats.isDirectory()) return "directory";
  if (stats.isSymbolicLink()) return "symlink";
  return "special";
}

/** The kind a directory entry names, or null when the file system left it unknown. */
export function kindOfDirent(dirent: Dirent): EntryKind | null {
  if (dirent.isFile()) return "file";
  if (dirent.isDirectory()) return "directory";
  if (dirent.isSymbolicLink()) return "symlink";
  if (dirent.isFIFO() || dirent.isSocket() || dirent.isBlockDevice() || dirent.isCharacterDevice()) return "special";
  return null;
}

function nameFields(name: Buffer): Pick<FileEntry, "name" | "nameIsUtf8" | "nameBase64"> {
  const text = name.toString("utf8");
  const isUtf8 = Buffer.from(text, "utf8").equals(name);
  return { name: text, nameIsUtf8: isUtf8, nameBase64: isUtf8 ? null : name.toString("base64") };
}

function modifiedAt(stats: Stats): string | null {
  const date = new Date(stats.mtimeMs);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function failureText(error: unknown): string {
  const code = errorCode(error) ?? "";
  return ERROR_TEXT[code] ?? `Cannot be read (${code || "unknown error"})`;
}

/**
 * One entry, from an `lstat` that never follows a link. Returns null when the entry vanished meanwhile.
 * `path` addresses the entry below an open directory descriptor.
 */
export async function buildEntry(
  name: Buffer,
  path: Buffer | string,
  direntKind: EntryKind | null,
  readers: EntryReaders,
): Promise<FileEntry | null> {
  let stats: Stats;
  try {
    stats = await readers.lstat(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    return {
      ...nameFields(name),
      kind: direntKind ?? "special",
      size: 0,
      modifiedAt: null,
      linkTarget: null,
      error: failureText(error),
    };
  }
  const kind = direntKind ?? kindOfStats(stats);
  let linkTarget: string | null = null;
  let error: string | null = null;
  if (kind === "symlink") {
    try {
      linkTarget = await readers.readlink(path);
    } catch (readlinkError) {
      if (errorCode(readlinkError) === "ENOENT") return null;
      error = failureText(readlinkError);
    }
  }
  return {
    ...nameFields(name),
    kind,
    size: kind === "file" ? stats.size : 0,
    modifiedAt: modifiedAt(stats),
    linkTarget,
    error,
  };
}
