import { listDisks, type Db } from "@notlost/core";
import { DiskError } from "./types.ts";

export const MAX_LABEL_LENGTH = 60;

/** The label as saved: trimmed, 1 to 60 characters, and not another disk's apart from case. */
export function checkLabel(db: Db, label: string, ownDiskId?: string): string {
  const trimmed = label.trim();
  if (trimmed.length === 0) throw new DiskError("label-missing", "Give the disk a label.");
  if (trimmed.length > MAX_LABEL_LENGTH) throw new DiskError("label-missing", `A label has at most ${MAX_LABEL_LENGTH} characters.`);
  const lowered = trimmed.toLowerCase();
  const taken = listDisks(db).some((disk) => disk.id !== ownDiskId && disk.label.toLowerCase() === lowered);
  if (taken) throw new DiskError("label-in-use", "Another disk has this label.");
  return trimmed;
}
