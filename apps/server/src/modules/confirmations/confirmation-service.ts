import type { ConfirmationOperation, IssueConfirmationBody, IssuedConfirmation } from "@notlost/contracts";
import { listDisks, listPools, type Database, type Db } from "@notlost/core";
import { HelperError, HelperUnavailable, type HelperClient } from "../../helper/index.ts";
import { DiskError, type DiskDevices } from "../disks/index.ts";
import { isAddedDisk } from "../disks/recognition.ts";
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
  | "busy"
  | "not-found"
  | "asleep"
  | "already-added"
  | "not-created-here"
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
 * The pool's name each operation's target is in, keyed by operation, as the helper's preview table is; null for the
 * operations of Prepare a disk, whose target is a disk or a pool that has no Pool of NotLost's yet.
 */
const poolOfTarget: { readonly [Operation in ConfirmationOperation]: (target: string) => string | null } = {
  "dataset.destroy": (target) => poolOfDataset(target),
  "zvol.destroy": (target) => poolOfDataset(target),
  "zvol.resize": (target) => poolOfDataset(target),
  "disk.wipe": () => null,
  "pool.destroy": () => null,
};

function poolOfDataset(target: string): string {
  return target.split("/")[0] ?? target;
}

export function createConfirmationService(options: ConfirmationServiceOptions): ConfirmationService {
  const db = options.database.db;
  return {
    async issue(body) {
      const pool = poolOfTarget[body.operation](body.target);
      if (pool !== null) requireImported(db, options.disks, pool);
      if (body.operation === "disk.wipe") await requireNotAdded(db, options.helper, body.target);
      if (body.operation === "pool.destroy") requireNoPool(db, body.target);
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
  let devices;
  try {
    ({ devices } = await helper.call("usb.list", {}));
  } catch (error) {
    throw toConfirmationError(error, null);
  }
  const device = devices.find((candidate) => candidate.busId === busId);
  if (device === undefined) throw new ConfirmationError("not-found", "The host does not list this USB disk.");
  const added = listDisks(db).find((disk) => isAddedDisk(disk, device));
  if (added !== undefined) throw new ConfirmationError("already-added", `This disk is added already, as ${added.label}.`);
}

/** A pool Prepare created can be destroyed until its Disk is added; one of NotLost's Pools never is from here. */
function requireNoPool(db: Db, name: string): void {
  if (listPools(db).some((pool) => pool.name === name)) {
    throw new ConfirmationError("not-created-here", `Pool ${name} is one of NotLost's Pools, so it isn't a preparation's.`);
  }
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
