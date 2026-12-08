import type { DatasetSummary } from "@notlost/contracts";
import { errorCode, errorMessage } from "../disks/index.ts";

/** What a run or a browse session using the Pool makes a change say (devices 0008). */
export const POOL_BUSY_TEXT = "A run is copying to this pool. Try again when it ends.";

/** A full dataset name's path below the Pool, or the Pool's name for the root dataset. */
export function pathBelowPool(name: string): string {
  const slash = name.indexOf("/");
  return slash === -1 ? name : name.slice(slash + 1);
}

/** The last part of a full name: "photos" of `tank/backups/photos`. */
export function lastPart(name: string): string {
  return name.slice(name.lastIndexOf("/") + 1);
}

/** How many levels below the root dataset: 0 for the root, 1 for `tank/backups`. */
export function depthOf(name: string): number {
  return name.split("/").length - 1;
}

/** The dataset that holds `name`, or null for the root dataset. */
export function parentOf(name: string): string | null {
  const slash = name.lastIndexOf("/");
  return slash === -1 ? null : name.slice(0, slash);
}

/** One part of a ZFS name: letters, digits and `_ . : -`, starting with a letter or digit. */
const PART = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
/** ZFS caps a full name at 255 characters. */
const NAME_MAX = 255;

/** Why one part of a name typed in a dialog can't be used, or null. */
export function partProblem(part: string): string | null {
  if (part === "") return "Enter a name.";
  if (part.includes("/")) return "A name can't hold /.";
  if (!/^[A-Za-z0-9]/.test(part)) return "Start the name with a letter or a digit.";
  if (!PART.test(part)) return "Use letters, digits and _ . : - only.";
  return null;
}

/** Why a full name can't be given to a new or a renamed dataset, or null: its length and whether it is taken. */
export function fullNameProblem(name: string, datasets: readonly DatasetSummary[]): string | null {
  if (name.length > NAME_MAX) return `The full name can be at most ${NAME_MAX} characters.`;
  if (datasets.some((dataset) => dataset.name === name)) return "A dataset or zvol with this name already exists.";
  return null;
}

/** The jobs as a sentence's list: "Photos, Music and Mail". */
export function listOfNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/** What a refused or failed dataset change says: the busy sentence for a run or a busy Pool, else the server's message. */
export function datasetErrorText(error: unknown): string {
  const code = errorCode(error);
  if (code === "run-active" || code === "busy") return POOL_BUSY_TEXT;
  return errorMessage(error);
}
