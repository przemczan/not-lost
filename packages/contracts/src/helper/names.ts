import { z } from "zod";

/** Control characters, including NUL, newline and DEL. */
const CONTROL_CHARACTER = /\p{Cc}/u;

/** A pool: ZFS syntax, no leading `-`, capped. */
export const poolNameSchema = z
  .string()
  .max(128)
  .regex(/^[A-Za-z][A-Za-z0-9_.:-]*$/);

/** Names `zpool create` keeps for vdev types, and `c<digit>…`, which it reads as a device (the host's `newPoolNameProblem`). */
const RESERVED_POOL_NAME = /^(mirror|raidz|draid|spare)|^(log|cache|special|dedup)$|^c\d/;

/** A name for a new pool: a pool name ZFS doesn't keep for itself. */
export const newPoolNameSchema = poolNameSchema
  .min(1)
  .refine((name) => !RESERVED_POOL_NAME.test(name), { message: "ZFS keeps this name for itself" });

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

/**
 * A mountpoint as a request gives it: an absolute path without empty, `.` or `..` parts and without NUL. Where it may
 * be (below the pool, `/mnt`, `/media` or `/srv`) is the helper's Mountpoints rule, checked there.
 */
export const mountpointSchema = z
  .string()
  .max(4096)
  .refine(
    (path) =>
      path.startsWith("/") &&
      path.length > 1 &&
      path
        .slice(1)
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== ".." && !part.includes("\0")),
    { message: "Must be an absolute path without empty, . or .. parts and without NUL" },
  );

/** A size in whole bytes, from 1 to 2^53−1. */
export const sizeBytesSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

/** What a read-only file operation looks at: the live dataset tree, or one snapshot of the scope's datasets. */
export const fileViewSchema = z.union([z.literal("live"), z.strictObject({ snapshot: snapshotNameSchema })]);

export type FileView = z.infer<typeof fileViewSchema>;

/** A zvol's size is a whole number of MiB (devices 0010). */
export const MEBIBYTE = 1024 * 1024;

/** A size in bytes as a request carries it; whether it is a whole MiB is the helper's rule (`invalid-size`). */
export const zvolSizeBytesSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

/** Whether `sizeBytes` is a zvol size: a whole number of MiB, at least 1 MiB. */
export function isZvolSize(sizeBytes: number): boolean {
  return Number.isSafeInteger(sizeBytes) && sizeBytes >= MEBIBYTE && sizeBytes % MEBIBYTE === 0;
}
