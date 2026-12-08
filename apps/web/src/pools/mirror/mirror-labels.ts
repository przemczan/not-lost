import {
  mirrorDiskBlockSchema,
  mirrorDiskLostErrorCodeSchema,
  type MirrorDiskLostErrorCode,
  type LeavingDiskFate,
  type MirrorDiskBlock,
  type MirrorDiskChange,
  type MirrorDiskMode,
  type MirrorDiskStep,
} from "@notlost/contracts";
import { errorCode, errorMessage, formatSize } from "../../disks/index.ts";
import { poolPath } from "../pool-labels.ts";

export const mirrorSteps: readonly MirrorDiskStep[] = ["pick", "wipe", "attach", "add"];

export const mirrorTitles: Record<MirrorDiskMode, string> = { add: "Add a mirror disk", replace: "Replace a mirror disk" };

export function mirrorStepLabel(step: MirrorDiskStep, mode: MirrorDiskMode): string {
  switch (step) {
    case "pick":
      return "Pick a disk";
    case "wipe":
      return "Wipe";
    case "attach":
      return mode === "add" ? "Attach" : "Replace";
    default:
      return "Add disk";
  }
}

/** `/pools/p1/mirror/add`, or `/pools/p1/mirror/replace?member=<vdev GUID>`. */
export function mirrorDiskPath(poolId: string, mode: MirrorDiskMode, member?: string): string {
  const path = poolPath(poolId, `mirror/${mode}`);
  return member === undefined ? path : `${path}?member=${encodeURIComponent(member)}`;
}

/** Why Add a mirror disk or Replace can't go on now. */
export function blockText(block: MirrorDiskBlock, mode: MirrorDiskMode): { title: string; text: string } {
  switch (block) {
    case "asleep":
      return { title: "Wake the pool first", text: "The pool isn't imported. Wake it, and this page goes on once it is awake." };
    case "read-only":
      return {
        title: "The pool is open read-only",
        text: "Close it from the pool's page, then wake it with both disks connected.",
      };
    case "run-active":
      return { title: "A sync run is using the pool", text: "Wait until the run ends, then try again." };
    case "resilvering":
      return { title: "The pool is resilvering", text: "ZFS is copying onto one of its disks. Wait until the copy ends, then try again." };
    default:
      return mode === "add"
        ? {
            title: "This pool is a Mirror already",
            text: "Add a mirror disk turns a Single pool into a Mirror. Use Replace on one of its disks instead.",
          }
        : { title: "This pool isn't a Mirror", text: "Replace gives a Mirror a new disk. Use Add a mirror disk on a Single pool instead." };
  }
}

/** What a refused or failed request of the flow says, by its error code; the server's message otherwise. */
export function mirrorErrorText(error: unknown, mode: MirrorDiskMode): string {
  const code = errorCode(error);
  const block = mirrorDiskBlockSchema.safeParse(code);
  if (block.success) {
    const { title, text } = blockText(block.data, mode);
    return `${title}. ${text}`;
  }
  switch (code) {
    case "not-found":
      return "The pool or its disk is no longer there.";
    case "too-small":
      return "This disk is smaller than the pool. Pick a bigger one.";
    case "not-prepared":
      return "This disk isn't wiped yet. Wipe it first.";
    case "target-in-use":
      return `The new disk is in use: ${errorMessage(error)}`;
    case "target-system":
      return "The new disk holds the system. NotLost never touches it.";
    case "helper-unavailable":
      return "NotLost's helper isn't answering. Try again in a moment.";
    default:
      return errorMessage(error);
  }
}

/** Why "<pool>'s other disk is lost" was refused, by its error code. */
export const lostErrorTexts: Record<MirrorDiskLostErrorCode, string> = {
  "not-incomplete":
    "The pool is no longer waiting for its other disk: that disk was added or marked missing meanwhile. Close this and look at the pool again.",
  "not-found": "The pool or its other disk is no longer there.",
};

/** What a refused or failed mark-lost says, by its error code; the server's message otherwise. */
export function lostErrorText(error: unknown): string {
  const code = mirrorDiskLostErrorCodeSchema.safeParse(errorCode(error));
  return code.success ? lostErrorTexts[code.data] : errorMessage(error);
}

/** A side of the mirror by its Disk: "Backup B", or "The missing disk" for one on no Disk. */
export const sideLabel = (side: { readonly diskLabel: string | null }) => side.diskLabel ?? "The missing disk";

/** "Smaller than the pool (2.0 TB)", the size of the side that stays. */
export function tooSmallLine(change: MirrorDiskChange): string {
  return change.staying.sizeBytes === null ? "Smaller than the pool" : `Smaller than the pool (${formatSize(change.staying.sizeBytes)})`;
}

/** What the Pool's Overview says once the flow is done, passed as the navigation's state. */
export interface MirrorDiskDone {
  readonly mode: MirrorDiskMode;
  /** The new Disk's label. */
  readonly added: string | null;
  /** Replace only: the Disk that leaves once the copy ends, and what becomes of it. */
  readonly leaving: { readonly label: string | null; readonly fate: LeavingDiskFate | null } | null;
}

export interface MirrorDiskDoneState {
  readonly mirrorDiskDone: MirrorDiskDone;
}

export function isMirrorDiskDoneState(state: unknown): state is MirrorDiskDoneState {
  return typeof state === "object" && state !== null && "mirrorDiskDone" in state;
}

/** The done alert's lines: what was added and, on a Replace, what becomes of the Disk that leaves. */
export function doneLines(done: MirrorDiskDone): { title: string; lines: string[] } {
  const added = done.added ?? "The new disk";
  const lines = [`${added} is copying the pool's data. The pool stays awake until the copy ends.`];
  if (done.mode === "add") return { title: `${added} added as a mirror disk`, lines };
  const leaving = done.leaving;
  const name = leaving?.label ?? null;
  if (name !== null) {
    if (leaving?.fate === "forgotten") {
      lines.push(
        `${name} leaves the pool once the copy ends. It holds no other pool, so NotLost forgets it. Prepare a disk can use it again.`,
      );
    } else if (leaving?.fate === "kept") {
      lines.push(`${name} leaves the pool once the copy ends. It holds another pool, so NotLost keeps it.`);
    } else {
      lines.push(`${name} leaves the pool once the copy ends.`);
    }
  }
  return { title: name === null ? `${added} replaced the missing disk` : `${added} replaced ${name}`, lines };
}
