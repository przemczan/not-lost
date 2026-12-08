import type { ConfirmationOperation, IssueConfirmationBody, IssuedConfirmation } from "@notlost/contracts";
import { listDisks, listPoolMembers, listPools, type Database, type Db } from "@notlost/core";
import { HelperError, HelperUnavailable, type HelperClient } from "../../helper/index.ts";
import { DiskError, type DiskDevices } from "../disks/index.ts";
import { isAddedDisk, type UsbDevice } from "../disks/recognition.ts";
import { isPoolGone } from "../snapshots/errors.ts";

/** Why a confirmation wasn't issued (platform 0016): the target's refusals, its Pool out of reach, or the host's. */
export type ConfirmationErrorCode =
  | "target-in-use"
  | "target-system"
  | "root-dataset"
  | "not-a-zvol"
  | "invalid-size"
  | "same-size"
  | "not-a-shrink"
  | "not-stored"
  | "partition-not-free"
  | "busy"
  | "not-found"
  | "asleep"
  | "read-only"
  | "already-added"
  | "not-prepared"
  | "invalid-request"
  | "zfs-failed"
  | "helper-unavailable";

export class ConfirmationError extends Error {
  override name = "ConfirmationError";
  readonly code: ConfirmationErrorCode;

  constructor(code: ConfirmationErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/** Typed confirmations of destructive operations (platform 0016), issued by the helper. Throws `ConfirmationError`. */
export interface ConfirmationService {
  issue(body: IssueConfirmationBody): Promise<IssuedConfirmation>;
}

export interface ConfirmationServiceOptions {
  readonly database: Database;
  readonly helper: HelperClient;
  readonly disks: Pick<DiskDevices, "requirePoolAwake">;
}

/**
 * The name of the Pool of NotLost's each operation's target is in, keyed by operation, as the helper's preview table
 * is; null for a target that is no Pool's: a disk to wipe, or a pool Prepare a disk created that has no Pool yet.
 */
const poolOfTarget: { readonly [Operation in ConfirmationOperation]: (target: string, db: Db) => string | null } = {
  "dataset.destroy": (target) => poolOfDataset(target),
  "zvol.destroy": (target) => poolOfDataset(target),
  "zvol.resize": (target) => poolOfDataset(target),
  "disk.wipe": () => null,
  // An added Pool is destroyed from its Settings (devices 0011), so must be imported; Prepare's own route refuses an
  // added Pool (devices 0006).
  "pool.destroy": (target, db) => (listPools(db).some((pool) => pool.name === target) ? target : null),
  // Replace takes one of NotLost's Pools, imported (devices spec).
  "pool.replaceMirrorDisk": (target) => target,
  // A stored Disk's Partition: its Pools may be asleep, and are exported once Add a pool starts (platform 0017).
  "partition.clearDestroyedPool": () => null,
};

function poolOfDataset(target: string): string {
  return target.split("/")[0] ?? target;
}

export function createConfirmationService(options: ConfirmationServiceOptions): ConfirmationService {
  const db = options.database.db;
  return {
    async issue(body) {
      const pool = poolOfTarget[body.operation](body.target, db);
      if (pool !== null) requireImported(db, options.disks, pool);
      if (body.operation === "disk.wipe") await requireNotAdded(db, options.helper, body.target);
      if (body.operation === "partition.clearDestroyedPool") await requireAdded(db, options.helper, body.target);
      if (body.operation === "pool.replaceMirrorDisk") await requireReplaceable(db, options.helper, body);
      try {
        return await options.helper.call("confirmation.issue", body);
      } catch (error) {
        throw toConfirmationError(error, pool);
      }
    },
  };
}

/** The target's Pool must be one of NotLost's, and imported now: a confirmation is never issued for a sleeping one. */
function requireImported(db: Db, disks: ConfirmationServiceOptions["disks"], name: string): void {
  const pools = listPools(db).filter((pool) => pool.name === name);
  if (pools.length === 0) throw new ConfirmationError("not-found", `There is no pool ${name}.`);
  for (const pool of pools) {
    try {
      disks.requirePoolAwake(pool.id);
      return;
    } catch (error) {
      if (!(error instanceof DiskError)) throw error;
    }
  }
  throw new ConfirmationError("asleep", `Pool ${name} is not imported.`);
}

/** A wipe takes a USB disk that isn't added (platform 0016); the helper checks the rest of the target. */
async function requireNotAdded(db: Db, helper: HelperClient, busId: string): Promise<void> {
  const device = await listedDevice(helper, busId);
  const added = listDisks(db).find((disk) => isAddedDisk(disk, device));
  if (added !== undefined) throw new ConfirmationError("already-added", `This disk is added already, as ${added.label}.`);
}

/** Clearing a destroyed pool's label takes an added Disk's USB disk only (platform 0017); the helper checks the rest. */
async function requireAdded(db: Db, helper: HelperClient, busId: string): Promise<void> {
  const device = await listedDevice(helper, busId);
  if (!listDisks(db).some((disk) => isAddedDisk(disk, device))) {
    throw new ConfirmationError("not-stored", "This USB disk isn't one of NotLost's disks.");
  }
}

async function listedDevice(helper: HelperClient, busId: string): Promise<UsbDevice> {
  let devices;
  try {
    ({ devices } = await helper.call("usb.list", {}));
  } catch (error) {
    throw toConfirmationError(error, null);
  }
  const device = devices.find((candidate) => candidate.busId === busId);
  if (device === undefined) throw new ConfirmationError("not-found", "The host does not list this USB disk.");
  return device;
}

/** Replace names a stored member of the Pool and a USB disk being prepared (devices spec); the helper checks the rest. */
async function requireReplaceable(
  db: Db,
  helper: HelperClient,
  body: { readonly target: string; readonly member: string; readonly busId: string },
): Promise<void> {
  const pool = listPools(db).find((candidate) => candidate.name === body.target);
  if (pool === undefined || !listPoolMembers(db, pool.id).some((member) => member.vdevGuid === body.member)) {
    throw new ConfirmationError("not-found", `Pool ${body.target} has no such disk.`);
  }
  let beingPrepared;
  try {
    ({ beingPrepared } = await helper.call("disk.readLayout", { busId: body.busId }));
  } catch (error) {
    // A disk being prepared stays bound: one the host lists no block device of isn't.
    if (error instanceof HelperError && error.code === "NotFound") beingPrepared = false;
    else throw toConfirmationError(error, null);
  }
  if (!beingPrepared) throw new ConfirmationError("not-prepared", "The disk isn't being prepared. Wipe it first.");
}

/** The target's refusals, a zvol's included (devices 0010): a filesystem, a size that isn't one, or the size it has. */
const targetReasons = [
  "target-in-use",
  "target-system",
  "root-dataset",
  "not-a-zvol",
  "invalid-size",
  "same-size",
  "not-a-shrink",
  "not-stored",
  "partition-not-free",
] as const;

const isTargetReason = (reason: string | undefined): reason is (typeof targetReasons)[number] =>
  targetReasons.some((candidate) => candidate === reason);

function toConfirmationError(error: unknown, pool: string | null): unknown {
  if (error instanceof HelperUnavailable) {
    return new ConfirmationError("helper-unavailable", "The helper cannot be reached.", { cause: error });
  }
  if (!(error instanceof HelperError)) return error;
  const options = { cause: error };
  if (pool !== null && isPoolGone(error, pool)) return new ConfirmationError("asleep", `Pool ${pool} is not imported.`, options);
  switch (error.code) {
    case "NotAllowed":
      if (error.reason === "pool-read-only") return new ConfirmationError("read-only", error.message, options);
      // Without a reason: a Pool the helper doesn't take as a known disk's, or a system pool.
      return new ConfirmationError(isTargetReason(error.reason) ? error.reason : "target-system", error.message, options);
    case "Busy":
      return new ConfirmationError("busy", error.message, options);
    case "NotFound":
      return new ConfirmationError("not-found", error.message, options);
    case "InvalidArguments":
      return new ConfirmationError("invalid-request", error.message, options);
    default:
      // The dry run failed, such as a clone outside the tree: the host's message says why.
      return new ConfirmationError("zfs-failed", error.message, options);
  }
}
