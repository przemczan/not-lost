import { z } from "zod";

export const FILE_LIST_BATCH_SIZE = 500;
export const FILE_LIST_MAX_ENTRIES = 50_000;

/** A directory entry (browse 0004). Links and special files are shown, never followed or opened. */
export const fileEntrySchema = z.strictObject({
  /** The name as UTF-8; invalid bytes become U+FFFD. */
  name: z.string(),
  /** False when the name is not valid UTF-8. Such a file cannot be read; `nameBase64` holds its bytes. */
  nameIsUtf8: z.boolean(),
  nameBase64: z.string().nullable(),
  kind: z.enum(["file", "directory", "symlink", "special"]),
  /** Bytes for a file, 0 otherwise. */
  size: z.number().int().nonnegative(),
  modifiedAt: z.iso.datetime().nullable(),
  /** The link's target text for a symlink. */
  linkTarget: z.string().nullable(),
  /** Set when the entry could not be read (`EACCES`, `EIO`): the UI shows an error badge. */
  error: z.string().nullable(),
});

export type FileEntry = z.infer<typeof fileEntrySchema>;

/** Starts a byte range of a file. Without `length` the range runs to the end of the file. */
export const fileRangeRequestSchema = z.strictObject({
  start: z.number().int().nonnegative(),
  length: z.number().int().positive().optional(),
});

/** The `file` reply line. `range.length` raw bytes follow it, then the helper closes the connection. */
export const fileHeaderSchema = z.strictObject({
  /** The file's whole size. */
  size: z.number().int().nonnegative(),
  range: z.strictObject({
    start: z.number().int().nonnegative(),
    length: z.number().int().nonnegative(),
  }),
});

export type FileHeader = z.infer<typeof fileHeaderSchema>;
