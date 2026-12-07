import type { FileEntry } from "@notlost/contracts";
import type { HelperContext } from "../context.ts";
import { createBodyStream, DEFAULT_IDLE_TIMEOUT_MS } from "../files/bodyStream.ts";
import { buildEntry, realReaders, type EntryReaders } from "../files/entries.ts";
import { listDirectory, notInSnapshotListing } from "../files/listing.ts";
import { openInside, type SafeOpenHooks } from "../files/safeOpen.ts";
import { resolveTarget, type FileTarget } from "../files/viewResolution.ts";
import { invalidArguments, notFound } from "../failure.ts";
import type { Handlers } from "../types.ts";

export interface FilesOptions {
  /** No byte consumed for this long ends a read with `TimedOut`. */
  readonly idleTimeoutMs?: number;
  readonly maxEntries?: number;
  readonly readers?: EntryReaders;
  readonly hooks?: SafeOpenHooks;
}

type FilesHandlers = Handlers<"files.list" | "files.stat" | "files.read">;

const directoryEntry = (name: string, modifiedAt: string | null): FileEntry => ({
  name,
  nameIsUtf8: true,
  nameBase64: null,
  kind: "directory",
  size: 0,
  modifiedAt,
  linkTarget: null,
  error: null,
});

export function createFilesHandlers(context: HelperContext, options: FilesOptions = {}): FilesHandlers {
  const hooks = options.hooks ?? {};
  const readers = options.readers ?? realReaders;

  const handlers: FilesHandlers = {
    async "files.list"(args: FileTarget, call: { signal: AbortSignal }) {
      const target = await resolveTarget(context, args);
      if (target.root === null) {
        // A dataset without this snapshot shows as empty, with a notice (browse 0005).
        if (target.components.length > 0) throw notFound("No such file or directory.");
        return notInSnapshotListing();
      }
      const { handle } = await openInside(target.root, target.components, "directory", hooks);
      const listingOptions = { readers, ...(options.maxEntries === undefined ? {} : { maxEntries: options.maxEntries }) };
      return listDirectory(handle, call.signal, listingOptions);
    },

    async "files.stat"(args: FileTarget) {
      const target = await resolveTarget(context, args);
      if (target.root === null) {
        if (target.components.length > 0) throw notFound("No such file or directory.");
        return { entry: directoryEntry(target.name, null) };
      }
      if (target.components.length === 0) {
        const { handle, stats } = await openInside(target.root, [], "directory", hooks);
        await handle.close();
        return { entry: directoryEntry(target.name, new Date(stats.mtimeMs).toISOString()) };
      }
      // The parent is opened safely; the last component is only looked at (`lstat`) through that descriptor, never opened.
      const parent = await openInside(target.root, target.components.slice(0, -1), "directory", hooks);
      try {
        const name = Buffer.from(target.components.at(-1) ?? "");
        const path = Buffer.concat([Buffer.from(`/proc/self/fd/${parent.handle.fd}/`), name]);
        const entry = await buildEntry(name, path, null, readers);
        if (entry === null) throw notFound("No such file or directory.");
        return { entry };
      } finally {
        await parent.handle.close();
      }
    },

    async "files.read"(
      args: FileTarget & { range?: { start: number; length?: number | undefined } | undefined },
      call: { signal: AbortSignal },
    ) {
      const target = await resolveTarget(context, args);
      if (target.root === null) throw notFound("No such file or directory.");
      const { handle, stats } = await openInside(target.root, target.components, "file", hooks);
      try {
        const size = stats.size;
        const start = args.range?.start ?? 0;
        if (start > size) throw invalidArguments("The range starts after the end of the file.");
        const length = Math.min(args.range?.length ?? size - start, size - start);
        const endUse = context.poolUse.begin(target.pool, "files");
        const body = createBodyStream({
          handle,
          start,
          length,
          idleTimeoutMs: options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
          onClose: endUse,
          signal: call.signal,
        });
        return { header: { size, range: { start, length } }, body };
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
  };
  return handlers;
}

export function filesHandlers(context: HelperContext): FilesHandlers {
  return createFilesHandlers(context);
}
