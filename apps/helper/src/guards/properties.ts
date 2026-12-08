import { join } from "node:path";
import type { DatasetPropertyChanges, DatasetPropertyName } from "@notlost/host";
import { notAllowed } from "../failure.ts";

/**
 * Where a mountpoint may be (helper spec, Mountpoints): `<pools>/<pool>` or below it, or below one of `others`. The
 * helper runs as root, so a mountpoint over `/etc` or `/usr` would hide the system. Tests point both at a temp folder.
 */
export interface MountpointRoots {
  readonly pools: string;
  readonly others: readonly string[];
}

export const DEFAULT_MOUNTPOINT_ROOTS: MountpointRoots = { pools: "/", others: ["/mnt", "/media", "/srv"] };

/** The folder a pool's root dataset mounts on by default, which it inherits back: `/<pool>`. */
export function poolFolder(roots: MountpointRoots, pool: string): string {
  return join(roots.pools, pool);
}

const isBelow = (path: string, folder: string): boolean => path.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

/**
 * Refuses a mountpoint outside the roots (`mountpoint-not-allowed`), or one with an empty, `.` or `..` part, which
 * could leave them. The request's schema already refuses those parts; an inherited path is checked here.
 */
export function requireAllowedMountpoint(roots: MountpointRoots, pool: string, path: string): void {
  const parts = path.split("/").slice(1);
  const plain = path.startsWith("/") && parts.every((part) => part !== "" && part !== "." && part !== "..");
  const own = poolFolder(roots, pool);
  if (plain && (path === own || isBelow(path, own) || roots.others.some((root) => isBelow(path, root)))) return;
  throw notAllowed(
    `${path} is not an allowed mountpoint: it must be ${own} or below it, or below ${roots.others.join(", ")}.`,
    "mountpoint-not-allowed",
    "mountpoint",
  );
}

/** Refuses a compression other than `off` and the port's algorithms (`property-not-applicable`). */
export function requireOfferedCompression(compression: string | undefined, algorithms: readonly string[]): void {
  if (compression === undefined || compression === "inherit" || compression === "off" || algorithms.includes(compression)) return;
  throw notAllowed(
    `Compression ${compression} is not offered: use off or ${algorithms.join(", ")}.`,
    "property-not-applicable",
    "compression",
  );
}

/** Changes as a request's schema answers them: a property left out may be there as `undefined`. */
export type RequestedChanges = { readonly [Name in DatasetPropertyName]?: DatasetPropertyChanges[Name] | undefined };

/** The changes as the port takes them, without the properties left out. */
export function portChanges(changes: RequestedChanges): DatasetPropertyChanges {
  const { compression, readOnly, quotaBytes, reservationBytes, mountpoint, accessTime } = changes;
  return {
    ...(compression === undefined ? {} : { compression }),
    ...(readOnly === undefined ? {} : { readOnly }),
    ...(quotaBytes === undefined ? {} : { quotaBytes }),
    ...(reservationBytes === undefined ? {} : { reservationBytes }),
    ...(mountpoint === undefined ? {} : { mountpoint }),
    ...(accessTime === undefined ? {} : { accessTime }),
  };
}
