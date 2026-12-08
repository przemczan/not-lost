import { isEmptyLayout, type DiskLayout, type PoolLayout, type UsbDisk } from "@notlost/host";
import type { ConfirmationIdentity } from "../confirmations.ts";
import type { HelperContext } from "../context.ts";
import { notAllowed, notFound } from "../failure.ts";
import type { DiskTarget } from "../guards/diskTarget.ts";
import type { PoolTarget } from "../guards/poolTarget.ts";
import type { ConfirmedSteps } from "./confirmation.ts";
import { diskName } from "./preparationSteps.ts";

/**
 * The checks of Add or replace a mirror disk (devices spec), apart from the operations' handlers so `confirmation.ts`
 * lists the replace's confirmed steps without an import cycle.
 */

/** `attach`: a Single pool gains a second side; `replace`: a two-way Mirror's side, present or missing, gives way. */
export type MirrorChange = "attach" | "replace";

/** What the checks read of a request: the pool by name, its leaf by vdev GUID, and the new disk by bus id. */
export interface MirrorRequest {
  readonly target: string;
  readonly member: string;
  readonly busId: string;
}

/** A mirror change the checks passed. */
export interface CheckedMirror {
  readonly pool: PoolTarget;
  /** The leaf the change names, by vdev GUID. */
  readonly member: string;
  /** The USB device of the leaf's disk; null for a missing leaf. */
  readonly memberDevice: UsbDisk | null;
  /** The disk being prepared that becomes the new side, its Whole disk empty. */
  readonly newDisk: DiskTarget;
  readonly newDiskLayout: DiskLayout;
}

const LAYOUT_TAKEN: Record<MirrorChange, PoolLayout> = { attach: "single", replace: "mirror" };

const LAYOUT_REFUSAL: Record<MirrorChange, string> = {
  attach: "only a Single pool takes a mirror disk",
  replace: "only a two-way Mirror has a side to replace",
};

/**
 * The pool-target checks; the pool's layout (Single for `attach`, a two-way Mirror for `replace`, else `NotAllowed`);
 * the leaf (the only one of a Single pool, or either side of a Mirror, present or missing, else `NotFound`); then the
 * new disk: being prepared, in no system pool, not in use, and with nothing on it at all (`target-in-use`).
 */
export async function checkMirrorChange(
  context: HelperContext,
  change: MirrorChange,
  { target, member, busId }: MirrorRequest,
): Promise<CheckedMirror> {
  const { poolTargets, diskTargets, ports } = context;
  const checked = await poolTargets.poolTarget(target);
  const { pool } = checked;
  if (pool.layout !== LAYOUT_TAKEN[change]) {
    throw notAllowed(`Pool ${pool.name} has a ${pool.layout} layout: ${LAYOUT_REFUSAL[change]}.`, "unsupported-layout");
  }

  let memberDisk: string | null;
  if (change === "attach") {
    const [only, ...others] = pool.members;
    if (only?.vdevGuid !== member || others.length > 0 || pool.absentMembers.length > 0) {
      throw notFound(`Leaf ${member} is not the only leaf of pool ${pool.name}.`);
    }
    memberDisk = only.disk;
  } else {
    const status = await ports.fileSystem.poolStatus(pool.name);
    const present = pool.members.find((candidate) => candidate.vdevGuid === member)?.disk;
    const listed = status.members.find((candidate) => candidate.vdevGuid === member);
    if (present === undefined && listed === undefined && !pool.absentMembers.includes(member)) {
      throw notFound(`Pool ${pool.name} has no leaf ${member}.`);
    }
    memberDisk = present ?? listed?.device ?? null;
  }
  const memberDevice = memberDisk === null ? null : (checked.devices.find((device) => device.blockDevices.includes(memberDisk)) ?? null);

  const newDisk = await diskTargets.diskBeingPrepared(busId);
  const newDiskLayout = await ports.diskPreparation.readLayout(newDisk.disk);
  if (!isEmptyLayout(newDiskLayout)) {
    throw notAllowed(`USB device ${busId} has a partition table or a signature: wipe it again first.`, "target-in-use");
  }
  return { pool: checked, member, memberDevice, newDisk, newDiskLayout };
}

/**
 * The pool's GUID, with the leaf that leaves, its disk's fingerprint (`missing` for a missing leaf) and the new disk's
 * bus id and fingerprint: a disk swapped in either place, or a side gone or back since, makes a confirmation stale.
 */
export function mirrorReplaceIdentity({ pool, member, memberDevice, newDisk }: CheckedMirror): ConfirmationIdentity {
  return {
    target: pool.pool.guid,
    goes: [
      `member ${member}`,
      `leaving ${memberDevice?.fingerprint ?? "missing"}`,
      `disk ${newDisk.device.busId} ${newDisk.device.fingerprint}`,
    ],
  };
}

/** `pool.replaceMirrorDisk`: the mirror checks, no dry run (the checks tell all there is), and the pool's name. */
export const mirrorReplaceSteps: ConfirmedSteps<MirrorRequest, CheckedMirror, null> = {
  check: (context, request) => checkMirrorChange(context, "replace", request),
  dryRun: async () => null,
  phrase: ({ pool }) => pool.pool.name,
  preview: ({ pool, member, memberDevice, newDisk, newDiskLayout }) => ({
    operation: "pool.replaceMirrorDisk",
    pool: pool.pool.name,
    guid: pool.pool.guid,
    leaving: { vdevGuid: member, disk: memberDevice === null ? null : diskName(memberDevice) },
    newDisk: {
      busId: newDisk.device.busId,
      fingerprint: newDisk.device.fingerprint,
      model: newDisk.device.model,
      sizeBytes: newDiskLayout.sizeBytes,
    },
  }),
  identity: (checked) => mirrorReplaceIdentity(checked),
};
