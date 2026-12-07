import { z } from "zod";

/** Control characters, including NUL, newline and DEL. */
const CONTROL_CHARACTER = /\p{Cc}/u;

/** A pool: ZFS syntax, no leading `-`, capped. */
export const poolNameSchema = z
  .string()
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9_.:-]*$/);

/** A dataset or the pool itself: components of ZFS syntax joined by `/`. */
export const datasetNameSchema = z
  .string()
  .max(255)
  .regex(/^[A-Za-z][A-Za-z0-9_.:-]*(\/[A-Za-z0-9][A-Za-z0-9_.:-]*)*$/);

/** The part of a snapshot name after `@`. */
export const snapshotNameSchema = z
  .string()
  .max(255)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);

export const NOTLOST_SNAPSHOT_PREFIX = "notlost-";

/** A snapshot the app owns: the only kind it may hold, release or destroy. */
export const notlostSnapshotNameSchema = snapshotNameSchema.refine((name) => name.startsWith(NOTLOST_SNAPSHOT_PREFIX), {
  message: `Must start with ${NOTLOST_SNAPSHOT_PREFIX}`,
});

/** The names the app gives its own snapshots (snapshots 0001). */
export const newSnapshotNameSchema = z.string().regex(/^notlost-(auto|manual)-\d{8}T\d{6}Z$/);

/** At most 200 characters, no control characters. */
export const snapshotLabelSchema = z
  .string()
  .max(200)
  .refine((label) => !CONTROL_CHARACTER.test(label), { message: "Must not contain control characters" });

/** A pool GUID as ZFS prints it: decimal text. */
export const poolGuidSchema = z.string().regex(/^\d{1,20}$/);

/** The sysfs name of a USB device, such as `2-1.3`. */
export const busIdSchema = z
  .string()
  .max(32)
  .regex(/^\d+-\d+(\.\d+)*$/);

export const uuidSchema = z.uuid();

/** A path relative to a view root or a mount. The empty string is the root itself. */
export const relativePathSchema = z
  .string()
  .max(4096)
  .refine((path) => path === "" || path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && !part.includes("\0")), {
    message: "Must be a relative path without empty, . or .. parts and without NUL",
  });

/** What a read-only file operation looks at: the live dataset tree, or one snapshot of the pool. */
export const fileViewSchema = z.union([z.literal("live"), z.strictObject({ snapshot: snapshotNameSchema })]);

export type FileView = z.infer<typeof fileViewSchema>;
