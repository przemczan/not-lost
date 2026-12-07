import type { Dir } from "node:fs";
import { opendir, type FileHandle } from "node:fs/promises";
import { FILE_LIST_BATCH_SIZE, FILE_LIST_MAX_ENTRIES, type FileEntry } from "@notlost/contracts";
import { errorCode } from "../errno.ts";
import { notAllowed } from "../failure.ts";
import type { EntriesReply } from "../types.ts";
import { buildEntry, kindOfDirent, realReaders, type EntryReaders } from "./entries.ts";

// Node accepts "buffer" here (names come back as Buffers) but its types do not list it.
const isBufferEncoding = (name: string): name is BufferEncoding => name === "buffer" || Buffer.isEncoding(name);

function bufferEncoding(): BufferEncoding {
  const name: string = "buffer";
  if (!isBufferEncoding(name)) throw new Error("Unsupported encoding.");
  return name;
}

export interface ListingOptions {
  readonly maxEntries?: number;
  readonly readers?: EntryReaders;
}

/** The listing of a dataset that has no snapshot of the view's name (browse 0005). */
export function notInSnapshotListing(): EntriesReply {
  return {
    batches: (async function* (): AsyncGenerator<FileEntry[]> {})(),
    truncated: () => false,
    notInSnapshot: true,
  };
}

/**
 * Reads the directory behind an open descriptor. The entries are addressed through `/proc/self/fd/N`, so
 * a swap of the path after the open changes nothing. The descriptor closes when the batches end or the
 * consumer stops early; a reply nobody iterates keeps it open until it is garbage collected.
 */
export async function listDirectory(handle: FileHandle, signal: AbortSignal, options: ListingOptions = {}): Promise<EntriesReply> {
  const maxEntries = options.maxEntries ?? FILE_LIST_MAX_ENTRIES;
  const readers = options.readers ?? realReaders;
  const directoryPath = `/proc/self/fd/${handle.fd}`;
  let directory: Dir;
  try {
    directory = await opendir(directoryPath, { encoding: bufferEncoding() });
  } catch (error) {
    await handle.close();
    if (errorCode(error) === "EACCES") throw notAllowed("Permission denied.");
    throw error;
  }
  let truncated = false;

  async function* batches(): AsyncGenerator<FileEntry[]> {
    try {
      let batch: FileEntry[] = [];
      let total = 0;
      for await (const dirent of directory) {
        if (signal.aborted) return;
        const name = Buffer.from(dirent.name);
        const entry = await buildEntry(name, Buffer.concat([Buffer.from(`${directoryPath}/`), name]), kindOfDirent(dirent), readers);
        if (entry === null) continue;
        if (total === maxEntries) {
          truncated = true;
          break;
        }
        batch.push(entry);
        total += 1;
        if (batch.length === FILE_LIST_BATCH_SIZE) {
          yield batch;
          batch = [];
        }
      }
      if (batch.length > 0) yield batch;
    } finally {
      await directory.close().catch(() => undefined);
      await handle.close();
    }
  }

  return { batches: batches(), truncated: () => truncated, notInSnapshot: false };
}
