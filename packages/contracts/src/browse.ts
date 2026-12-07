import { z } from "zod";
import { datasetNameSchema, relativePathSchema, snapshotNameSchema } from "./helper/names.ts";

/** Entries per page of a listing (browse 0004). */
export const BROWSE_PAGE_SIZE = 500;

/** How long a browse session keeps the disk awake after its last request (browse 0002). */
export const BROWSE_SESSION_MS = 10 * 60_000;

/** What the browser shows: the live files, or one snapshot by its name (the part after `@`). */
export const browseViewSchema = z.strictObject({ snapshot: snapshotNameSchema.optional() });
export type BrowseView = z.infer<typeof browseViewSchema>;

/** What Disk › Files browses (browse 0006): one dataset by its full ZFS name, or null for the whole disk. */
export const browseScopeSchema = z.strictObject({ dataset: z.string().nullable() });
export type BrowseScope = z.infer<typeof browseScopeSchema>;

const emptyIsAbsent = (value: unknown) => (value === "" ? undefined : value);

/** `snapshot=` (empty) is the live view. */
const snapshotQuery = z.preprocess(emptyIsAbsent, snapshotNameSchema.optional());

/** `dataset=` (empty or absent) is the whole disk. */
const datasetQuery = z.preprocess(emptyIsAbsent, datasetNameSchema.optional());

/**
 * Where a request looks: the scope, the view, and a path relative to the scope's root (`""` is the root). Only the
 * shape is checked here; the helper applies the path rules (helper-spec, Paths).
 */
export const browseTargetQuerySchema = z.strictObject({
  dataset: datasetQuery,
  snapshot: snapshotQuery,
  path: relativePathSchema.default(""),
});
export type BrowseTargetQuery = z.infer<typeof browseTargetQuerySchema>;

export const listFilesQuerySchema = z.strictObject({
  dataset: datasetQuery,
  snapshot: snapshotQuery,
  path: relativePathSchema.default(""),
  /** Starts at 1. Page 1 always reads the folder again; later pages may come from the session's cache. */
  page: z.coerce.number().int().min(1).default(1),
});
export type ListFilesQuery = z.infer<typeof listFilesQuerySchema>;

/** A child dataset is a `dataset`: it opens like a folder. */
export const browseEntryTypeSchema = z.enum(["file", "directory", "dataset", "symlink", "special"]);
export type BrowseEntryType = z.infer<typeof browseEntryTypeSchema>;

/**
 * Why an entry can't be downloaded. When several apply, the first in this list wins, so `not-utf8` also marks a
 * folder that can't be opened (its path can't be written in a request).
 */
export const notDownloadableReasonSchema = z.enum(["not-utf8", "symlink", "special", "unreadable", "not-a-file"]);
export type NotDownloadableReason = z.infer<typeof notDownloadableReasonSchema>;

export const browseEntrySchema = z.strictObject({
  /** The name as the path uses it. For a name that isn't valid UTF-8 it is lossy and can't be used in a path. */
  name: z.string(),
  /** The name to show: invalid UTF-8 bytes escaped as `\xNN` (browse 0004). */
  displayName: z.string(),
  type: browseEntryTypeSchema,
  /** Bytes of a file; null for anything else, or when it couldn't be read. */
  sizeBytes: z.number().int().nonnegative().nullable(),
  modifiedAt: z.iso.datetime().nullable(),
  /** A symlink's target text. Never followed. */
  linkTarget: z.string().optional(),
  /** Set when the entry couldn't be read (`EACCES`, `EIO`): the UI shows an error badge. */
  error: z.strictObject({ code: z.string() }).optional(),
  downloadable: z.boolean(),
  /** Set exactly when `downloadable` is false. */
  reason: notDownloadableReasonSchema.optional(),
});
export type BrowseEntry = z.infer<typeof browseEntrySchema>;

export const fileListingPageSchema = z.strictObject({
  scope: browseScopeSchema,
  view: browseViewSchema,
  path: z.string(),
  entries: z.array(browseEntrySchema),
  page: z.number().int().min(1),
  /** At least 1, also for an empty folder. */
  pageCount: z.number().int().min(1),
  total: z.number().int().nonnegative(),
  /** The folder had more than 50,000 entries: these are the first 50,000, in the order the disk gave them. */
  truncated: z.boolean(),
  /** In a snapshot view, the dataset this path is in has no snapshot of that name: no entries (browse 0005). */
  notInSnapshot: z.boolean(),
  /**
   * Filled only when `notInSnapshot` is true: the datasets below this one that hold the snapshot, each with its path
   * in the scope, so the user can reach them (browse 0006).
   */
  inSnapshotBelow: z.array(z.strictObject({ dataset: z.string(), path: z.string() })),
});
export type FileListingPage = z.infer<typeof fileListingPageSchema>;

/**
 * The `code` of a browse request's error answer:
 * - 400 `invalid-path`: the path isn't a relative path, or has `..`, `.` or NUL; `invalid-request`: another parameter.
 * - 404 `not-found`: no such disk, file or folder; `dataset-not-found`: the pool has no dataset of that name;
 *   `snapshot-not-found`: neither the scope's dataset nor any dataset below it has a snapshot of that name.
 * - 409 `asleep`, `waking`, `locked`: browsing never wakes a disk and v1 doesn't unlock one (browse 0002, 0005);
 *   `not-browsable`: the dataset is a volume, unmounted or `canmount=off` (browse 0006);
 *   `not-a-directory`; `not-downloadable`, with the reason in the message; `session-ended`: the browse session
 *   ended while the request ran.
 * - 502 `host-error`: the host refused, such as a disabled `snapdir`; the message is the host's own.
 * - 503 `helper-unavailable`. 504 `timed-out`: the disk didn't answer in time.
 */
export const browseErrorCodes = [
  "invalid-path",
  "invalid-request",
  "not-found",
  "dataset-not-found",
  "snapshot-not-found",
  "asleep",
  "waking",
  "locked",
  "not-browsable",
  "not-a-directory",
  "not-downloadable",
  "session-ended",
  "host-error",
  "helper-unavailable",
  "timed-out",
] as const;
export const browseErrorCodeSchema = z.enum(browseErrorCodes);
export type BrowseErrorCode = z.infer<typeof browseErrorCodeSchema>;

/** `GET /api/disks/:diskId/files?dataset=&snapshot=&path=&page=`: one page of a folder. */
export const listFilesRoute = {
  method: "GET",
  path: "/api/disks/:diskId/files",
  query: listFilesQuerySchema,
  response: fileListingPageSchema,
} as const;

/**
 * `GET|HEAD /api/disks/:diskId/files/download?dataset=&snapshot=&path=`: the file's bytes as an attachment, with single
 * byte ranges (browse 0003). Errors are JSON.
 */
export const downloadFileRoute = {
  method: ["GET", "HEAD"],
  path: "/api/disks/:diskId/files/download",
  query: browseTargetQuerySchema,
} as const;

/** `DELETE /api/disks/:diskId/browse-session`: 204, also when no session is open; 404 for an unknown disk. */
export const endBrowseSessionRoute = {
  method: "DELETE",
  path: "/api/disks/:diskId/browse-session",
} as const;

/** The URL a Download link points at. */
export function downloadFileUrl(
  diskId: string,
  target: { readonly dataset?: string | undefined; readonly snapshot?: string | undefined; readonly path: string },
): string {
  const query = new URLSearchParams();
  if (target.dataset !== undefined) query.set("dataset", target.dataset);
  if (target.snapshot !== undefined) query.set("snapshot", target.snapshot);
  query.set("path", target.path);
  return `/api/disks/${encodeURIComponent(diskId)}/files/download?${query.toString()}`;
}
