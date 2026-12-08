import { datasetErrorCodeSchema, datasetPropertyNameSchema, type DatasetErrorCode, type DatasetPropertyName } from "@notlost/contracts";
import { errorCode } from "../disks/index.ts";
import { ApiError } from "../fetch-json.ts";

// How the Properties drawer and New dataset name, show and read a Dataset's properties (devices 0009).

export const PROPERTY_LABELS: Record<DatasetPropertyName, string> = {
  compression: "Compression",
  quotaBytes: "Quota",
  reservationBytes: "Reservation",
  mountpoint: "Mountpoint",
  readOnly: "Read-only",
  accessTime: "Access time",
};

/** Where a Dataset's mountpoint may be: the helper's Mountpoints rule. */
export const MOUNTPOINT_HINT = "It may be below the pool, /mnt, /media or /srv.";

/** Why the root dataset's Not mounted box is disabled: the helper refuses `none` there (`root-mountpoint`). */
export const ROOT_MOUNTED_REASON = "The pool's root dataset stays mounted.";

/** The property refusals, said as people read them; the rest say the server's message. */
const PROPERTY_REFUSALS: Partial<Record<DatasetErrorCode, string>> = {
  "root-mountpoint": ROOT_MOUNTED_REASON,
  "mountpoint-not-allowed": `This mountpoint isn't allowed. ${MOUNTPOINT_HINT}`,
  "property-not-applicable": "This property doesn't apply here.",
};

/** What a property refusal says, or undefined for a refusal without a label of its own. */
export function propertyRefusalText(error: unknown): string | undefined {
  const code = datasetErrorCodeSchema.safeParse(errorCode(error));
  return code.success ? PROPERTY_REFUSALS[code.data] : undefined;
}

/** The property a refusal is about, as the error body names it; undefined for a refusal of the whole change. */
export function refusedProperty(error: unknown): DatasetPropertyName | undefined {
  const property = datasetPropertyNameSchema.safeParse(error instanceof ApiError ? error.body?.property : undefined);
  return property.success ? property.data : undefined;
}

/** "Off" for `off`; an algorithm as the host names it. */
export function compressionLabel(value: string): string {
  return value === "off" ? "Off" : value;
}

/** The units a size is typed in, in bytes, as `formatSize` counts them. */
export const SIZE_UNITS = { GB: 1e9, TB: 1e12 } as const;
type SizeUnit = keyof typeof SIZE_UNITS;

/** A size as typed: the amount, its unit, and whether the box for no size (None, or Inherit) is ticked. */
export interface SizeDraft {
  readonly amount: string;
  readonly unit: SizeUnit;
  readonly empty: boolean;
}

/** A size in bytes as the size field shows it: in TB from 1 TB, else in GB; null ticks the box. */
export function sizeDraftOf(bytes: number | null): SizeDraft {
  if (bytes === null) return { amount: "", unit: "GB", empty: true };
  const unit: SizeUnit = bytes >= SIZE_UNITS.TB ? "TB" : "GB";
  return { amount: String(Number((bytes / SIZE_UNITS[unit]).toFixed(3))), unit, empty: false };
}

/** What a typed value reads as: the value, or why it can't be saved. */
export type Parsed<Value> = { readonly ok: true; readonly value: Value } | { readonly ok: false; readonly problem: string };

/** The bytes a size field holds: null with its box ticked. */
export function bytesOf(draft: SizeDraft, emptyLabel: string): Parsed<number | null> {
  if (draft.empty) return { ok: true, value: null };
  const amount = Number(draft.amount.trim());
  if (draft.amount.trim() === "" || !Number.isFinite(amount) || amount <= 0) {
    return { ok: false, problem: `Enter a size above 0, or tick ${emptyLabel}.` };
  }
  return { ok: true, value: Math.max(1, Math.round(amount * SIZE_UNITS[draft.unit])) };
}

/** A mountpoint as typed: the path, and whether the box for none (Not mounted, or Inherit) is ticked. */
export interface MountpointDraft {
  readonly path: string;
  readonly empty: boolean;
}

export function mountpointDraftOf(mountpoint: string | null): MountpointDraft {
  return mountpoint === null ? { path: "", empty: true } : { path: mountpoint, empty: false };
}

/** The mountpoint a field holds: null with its box ticked. Where it may be is the helper's check. */
export function mountpointOf(draft: MountpointDraft, emptyLabel: string): Parsed<string | null> {
  if (draft.empty) return { ok: true, value: null };
  const path = draft.path.trim().replace(/(?<=.)\/+$/, "");
  if (path === "") return { ok: false, problem: `Enter a path, or tick ${emptyLabel}.` };
  if (!path.startsWith("/") || path === "/") return { ok: false, problem: "Enter a full path below /, such as /mnt/photos." };
  if (
    path
      .slice(1)
      .split("/")
      .some((part) => part === "" || part === "." || part === "..")
  ) {
    return { ok: false, problem: "A path can't hold empty, . or .. parts." };
  }
  return { ok: true, value: path };
}
