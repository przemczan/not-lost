import {
  isZvolSize,
  type ConfirmationOperation,
  type ConfirmationPreview,
  type ConfirmationRequestArguments,
  type DestroyGoes,
} from "@notlost/contracts";
import type { DestroyCandidate } from "@notlost/host";
import type { ConfirmationIdentity } from "../confirmations.ts";
import type { HelperContext } from "../context.ts";
import { HelperFailure, isRefusal, notAllowed, toHelperFailure } from "../failure.ts";
import { poolLockKey } from "../locks.ts";
import { poolOfDataset, type KnownDataset } from "../targets.ts";
import type { Handlers, HelperLogger } from "../types.ts";
import { mirrorReplaceSteps } from "./mirrorSteps.ts";
import { partitionClearSteps, partitionClearTarget } from "./poolAdditionSteps.ts";
import { diskWipeSteps, poolDestroySteps } from "./preparationSteps.ts";

/** The request `confirmation.issue` takes for each operation, keyed by operation. */
export type ConfirmationRequestFor = {
  readonly [Operation in ConfirmationOperation]: Extract<ConfirmationRequestArguments, { operation: Operation }>;
};

/**
 * One confirmed operation's steps (platform 0016): its target checks, its dry run, and from their answers the phrase
 * the user types, the preview the screen shows and the identity a later use is compared with. The operation's own
 * handler runs `check`, `dryRun` and `identity` again under its lock, so issue and use can't drift. `Request` is the
 * part of the operation's request the checks read, such as its target.
 */
export interface ConfirmedSteps<Request, Checked, Plan> {
  readonly check: (context: HelperContext, request: Request) => Promise<Checked>;
  /**
   * Changes nothing; throws `CommandFailed` with the host's message when the host refuses the plan. An operation
   * whose checks tell all there is to confirm answers its plan without running anything.
   */
  readonly dryRun: (context: HelperContext, checked: Checked) => Promise<Plan>;
  readonly phrase: (checked: Checked, plan: Plan) => string;
  readonly preview: (checked: Checked, plan: Plan) => ConfirmationPreview;
  readonly identity: (checked: Checked, plan: Plan) => ConfirmationIdentity;
}

/** What `confirmation.issue` needs of an entry, its steps run in order on the whole request. */
export interface ConfirmedOperation<Request> {
  prepare(context: HelperContext, request: Request): Promise<PreparedConfirmation>;
}

export interface PreparedConfirmation {
  readonly phrase: string;
  readonly preview: ConfirmationPreview;
  readonly identity: ConfirmationIdentity;
}

function confirmed<Request, Checked, Plan>(steps: ConfirmedSteps<Request, Checked, Plan>): ConfirmedOperation<Request> {
  return {
    async prepare(context, request) {
      const checked = await steps.check(context, request);
      const plan = await steps.dryRun(context, checked);
      return { phrase: steps.phrase(checked, plan), preview: steps.preview(checked, plan), identity: steps.identity(checked, plan) };
    },
  };
}

/** A dataset or zvol destroy's dry run: everything that goes, by kind, and the bytes freed. */
export interface DatasetDestroyPlan {
  readonly goes: DestroyGoes;
  readonly reclaimBytes: number;
}

/** What a destroy's checks read of its request. */
export interface DestroyRequest {
  readonly target: string;
}

/** Groups a destroy's candidates by kind, each list sorted, as the preview and the answer show them. */
export function groupGoes(candidates: readonly DestroyCandidate[]): DestroyGoes {
  const named = (type: DestroyCandidate["type"]) =>
    candidates
      .filter((candidate) => candidate.type === type)
      .map((candidate) => candidate.name)
      .toSorted();
  return { datasets: named("filesystem"), zvols: named("zvol"), snapshots: named("snapshot") };
}

/** The pool's GUID and the full name: a pool renamed or swapped for another of that name makes it differ. */
export function datasetIdentityTarget({ pool, dataset }: KnownDataset): string {
  return `${pool.guid}/${dataset.name}`;
}

/** `zfs destroy -nvp -r` of the checked target: what would go. */
async function destroyDryRun(context: HelperContext, { dataset }: KnownDataset): Promise<DatasetDestroyPlan> {
  const outcome = await context.ports.fileSystem.destroy(dataset.name, { dryRun: true });
  if (!outcome.ok) throw new HelperFailure("CommandFailed", outcome.message ?? `${dataset.name} can't be destroyed.`);
  return { goes: groupGoes(outcome.candidates), reclaimBytes: outcome.reclaimBytes };
}

function destroyIdentity(checked: KnownDataset, { goes }: DatasetDestroyPlan): ConfirmationIdentity {
  return { target: datasetIdentityTarget(checked), goes: [...goes.datasets, ...goes.zvols, ...goes.snapshots] };
}

type DestroySteps = ConfirmedSteps<DestroyRequest, KnownDataset, DatasetDestroyPlan>;

/** `dataset.destroy`: the filesystem-target checks, `zfs destroy -nvp -r`, and the full name as the phrase. */
export const datasetDestroySteps: DestroySteps = {
  check: (context, { target }) => context.datasetTargets.filesystemTarget(target),
  dryRun: destroyDryRun,
  phrase: ({ dataset }) => dataset.name,
  preview: ({ dataset }, { goes, reclaimBytes }) => ({ operation: "dataset.destroy", dataset: dataset.name, goes, reclaimBytes }),
  identity: destroyIdentity,
};

/** `zvol.destroy`: the zvol-target checks, `zfs destroy -nvp -r`, and the full name as the phrase. */
export const zvolDestroySteps: DestroySteps = {
  check: (context, { target }) => context.datasetTargets.zvolTarget(target),
  dryRun: destroyDryRun,
  phrase: ({ dataset }) => dataset.name,
  preview: ({ dataset }, { goes, reclaimBytes }) => ({
    operation: "zvol.destroy",
    zvol: dataset.name,
    snapshots: goes.snapshots,
    reclaimBytes,
  }),
  identity: destroyIdentity,
};

/** A zvol resize the checks found: the zvol, its size now and the size asked for, which differ. */
export interface CheckedResize extends KnownDataset {
  readonly sizeBytesNow: number;
  readonly sizeBytesAfter: number;
}

/** What a resize's checks read of its request. */
export interface ResizeRequest {
  readonly target: string;
  readonly sizeBytes: number;
}

/** Refuses a size that isn't a whole MiB of at least 1 MiB (`invalid-size`). */
export function requireZvolSize(sizeBytes: number): void {
  if (!isZvolSize(sizeBytes))
    throw notAllowed(`${sizeBytes} bytes isn't a zvol size: a whole number of MiB, at least 1 MiB.`, "invalid-size");
}

/**
 * A resize's checks, whether it grows or shrinks: a zvol size, the zvol-target checks, and a size other than the
 * one it has (`same-size`).
 */
export async function checkResize(context: HelperContext, { target, sizeBytes }: ResizeRequest): Promise<CheckedResize> {
  requireZvolSize(sizeBytes);
  const known = await context.datasetTargets.zvolTarget(target);
  const sizeBytesNow = known.dataset.sizeBytes ?? 0;
  if (sizeBytes === sizeBytesNow) throw notAllowed(`${target} is ${sizeBytes} bytes already.`, "same-size");
  return { ...known, sizeBytesNow, sizeBytesAfter: sizeBytes };
}

/** The resize as what goes: the size now and after, so a zvol resized since makes a confirmation stale. */
export function resizeIdentity(checked: CheckedResize): ConfirmationIdentity {
  return { target: datasetIdentityTarget(checked), goes: [`${checked.dataset.name}@${checked.sizeBytesNow}→${checked.sizeBytesAfter}`] };
}

/** `zvol.resize`, a shrink only: the resize checks, no dry run (the checks tell what is lost), and the full name. */
export const zvolResizeSteps: ConfirmedSteps<ResizeRequest, CheckedResize, null> = {
  check: async (context, request) => {
    const checked = await checkResize(context, request);
    if (checked.sizeBytesAfter > checked.sizeBytesNow) {
      throw notAllowed(`${request.target} would grow: only a shrink is confirmed.`, "not-a-shrink");
    }
    return checked;
  },
  dryRun: async () => null,
  phrase: ({ dataset }) => dataset.name,
  preview: ({ dataset, sizeBytesNow, sizeBytesAfter }) => ({
    operation: "zvol.resize",
    zvol: dataset.name,
    sizeBytesNow,
    sizeBytesAfter,
    bytesLost: sizeBytesNow - sizeBytesAfter,
  }),
  identity: resizeIdentity,
};

/** Every operation `confirmation.issue` issues for. Another one adds its entry here and its preview to the contract. */
export const confirmedOperations: { readonly [Operation in ConfirmationOperation]: ConfirmedOperation<ConfirmationRequestFor[Operation]> } =
  {
    "dataset.destroy": confirmed(datasetDestroySteps),
    "zvol.destroy": confirmed(zvolDestroySteps),
    "zvol.resize": confirmed(zvolResizeSteps),
    "disk.wipe": confirmed(diskWipeSteps),
    "pool.destroy": confirmed(poolDestroySteps),
    "pool.replaceMirrorDisk": confirmed(mirrorReplaceSteps),
    "partition.clearDestroyedPool": confirmed(partitionClearSteps),
  };

/** What the confirmation is kept for: the request's target, and for a Partition's label its number too. */
function confirmationTarget(request: ConfirmationRequestArguments): string {
  return request.operation === "partition.clearDestroyedPool" ? partitionClearTarget(request.target, request.partition) : request.target;
}

function prepareConfirmation<Operation extends ConfirmationOperation>(
  context: HelperContext,
  operation: Operation,
  request: ConfirmationRequestFor[Operation],
): Promise<PreparedConfirmation> {
  return confirmedOperations[operation].prepare(context, request);
}

/** A typed confirmation as a request carries it. */
export interface ConfirmationArgument {
  readonly id: string;
  readonly typed: string;
}

/** What a confirmed destroy answers, whether the command worked or not. */
export interface DestroyAnswer {
  readonly ok: boolean;
  readonly message: string | null;
  readonly goes: DestroyGoes;
  readonly reclaimBytes: number;
}

/**
 * A confirmed destroy (`dataset.destroy`, `zvol.destroy`): the checks, the dry run and the confirmation all run under
 * the pool's lock, before `zfs destroy -r`. Once the command ran its failure is an answer (`ok: false`), so the server
 * audits it; a refusal before it is an error. Journalled either way, with the confirmation id, never the typed text.
 */
export async function runConfirmedDestroy(
  context: HelperContext,
  operation: "dataset.destroy" | "zvol.destroy",
  steps: DestroySteps,
  target: string,
  confirmation: ConfirmationArgument | undefined,
): Promise<DestroyAnswer> {
  const { guard, locks, confirmations, logger, ports } = context;
  let line: ConfirmedJournalLine = { operation, target, identity: undefined, confirmationId: confirmation?.id };
  try {
    const pool = await guard.knownImportedPool(poolOfDataset(target));
    const result = await locks.run(poolLockKey(pool.guid), async (): Promise<DestroyAnswer> => {
      const checked = await steps.check(context, { target });
      line = { ...line, identity: datasetIdentityTarget(checked) };
      const plan = await steps.dryRun(context, checked).catch((error: unknown) => {
        // The plan worked when the confirmation was issued, so the target has changed since. The confirmation is
        // used up all the same, and a missing or wrong one is still told as such.
        confirmations.consume(confirmation?.id, {
          operation,
          target,
          typed: confirmation?.typed ?? "",
          identityNow: { target: datasetIdentityTarget(checked), goes: [] },
        });
        throw error;
      });
      confirmations.consume(confirmation?.id, {
        operation,
        target,
        typed: confirmation?.typed ?? "",
        identityNow: steps.identity(checked, plan),
      });
      const outcome = await ports.fileSystem.destroy(target, { dryRun: false });
      // On a failure the host lists nothing, so the answer names what the command was to take.
      return outcome.ok
        ? { ok: true, message: null, goes: groupGoes(outcome.candidates), reclaimBytes: outcome.reclaimBytes }
        : { ok: false, message: outcome.message, goes: plan.goes, reclaimBytes: 0 };
    });
    journalConfirmed(logger, line, result.ok ? "ok" : "failed");
    return result;
  } catch (error) {
    journalConfirmedError(logger, line, error);
    throw error;
  }
}

export interface ConfirmedJournalLine {
  readonly operation: string;
  /** As the request names it. */
  readonly target: string;
  /** The target's identity, once the checks found it. */
  readonly identity: string | undefined;
  readonly confirmationId: string | undefined;
}

/** `pool.replaceMirrorDisk`'s line: its target is the pool, the leaf and the new disk together. */
export type MirrorJournalLine = ConfirmedJournalLine & { readonly member: string; readonly busId: string };

/** `partition.clearDestroyedPool`'s line: its target is the stored Disk and the Partition, its identity the old pool's GUID. */
export type PartitionClearJournalLine = ConfirmedJournalLine & { readonly partition: number };

/** `pool.attachMirrorDisk`'s line, which has no confirmation. */
export interface AttachJournalLine {
  readonly operation: "pool.attachMirrorDisk";
  readonly pool: string;
  /** The pool's GUID, once the checks found it. */
  readonly guid: string | undefined;
  readonly member: string;
  readonly busId: string;
}

type JournalLine = ConfirmedJournalLine | MirrorJournalLine | PartitionClearJournalLine | AttachJournalLine;

/**
 * The journal line of a confirmed request or an issue (platform 0016): the operation, the target and its identity,
 * the confirmation id and the outcome. Never the typed text. The server's per-request line carries no arguments, so
 * this is the record the web process can't write to. `failed`: the host command ran and failed.
 */
export function journalConfirmed(logger: HelperLogger, line: JournalLine, outcome: "ok" | "failed"): void {
  if (outcome === "ok") logger.info({ ...line, outcome }, "confirmed operation");
  else logger.warn({ ...line, outcome }, "confirmed operation failed");
}

/** The journal line of a confirmed request or an issue that threw: refused by a check, or failed. */
export function journalConfirmedError(logger: HelperLogger, line: JournalLine, error: unknown): void {
  const failure = toHelperFailure(error);
  const outcome = isRefusal(failure.code) ? "refused" : "failed";
  const fields = { ...line, outcome, code: failure.code, ...(failure.reason === undefined ? {} : { reason: failure.reason }) };
  if (outcome === "refused") logger.warn(fields, "confirmed operation refused");
  else logger.error(fields, "confirmed operation failed");
}

export function confirmationHandlers(context: HelperContext): Handlers<"confirmation.issue"> {
  const { confirmations, logger } = context;
  return {
    // Read-only, so no lock: the operation's own request checks everything again under its lock.
    "confirmation.issue": async (request) => {
      const { operation, target } = request;
      const line = {
        operation: `confirmation.issue:${operation}`,
        target,
        identity: undefined,
        // A mirror disk replace's target is the pool, the leaf and the new disk together.
        ...(request.operation === "pool.replaceMirrorDisk" ? { member: request.member, busId: request.busId } : {}),
        // A destroyed pool's label is on one Partition of the disk.
        ...(request.operation === "partition.clearDestroyedPool" ? { partition: request.partition } : {}),
        confirmationId: undefined,
      };
      try {
        const prepared = await prepareConfirmation(context, request.operation, request);
        const issued = confirmations.issue({ operation, target: confirmationTarget(request), ...prepared });
        journalConfirmed(logger, { ...line, identity: prepared.identity.target, confirmationId: issued.confirmationId }, "ok");
        return { confirmationId: issued.confirmationId, phrase: issued.phrase, preview: prepared.preview, expiresAt: issued.expiresAt };
      } catch (error) {
        journalConfirmedError(logger, line, error);
        throw error;
      }
    },
  };
}
