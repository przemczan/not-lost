import type { ConfirmationOperation, ConfirmationPreview, DestroyGoes } from "@notlost/contracts";
import type { DestroyCandidate } from "@notlost/host";
import type { ConfirmationIdentity } from "../confirmations.ts";
import type { HelperContext } from "../context.ts";
import { HelperFailure, isRefusal, toHelperFailure } from "../failure.ts";
import type { KnownDataset } from "../targets.ts";
import type { Handlers, HelperLogger } from "../types.ts";

/**
 * One confirmed operation's steps (platform 0016): its target checks, its dry run, and from their answers the phrase
 * the user types, the preview the screen shows and the identity a later use is compared with. The operation's own
 * handler runs `check`, `dryRun` and `identity` again under its lock, so issue and use can't drift.
 */
export interface ConfirmedSteps<Checked, Plan> {
  readonly check: (context: HelperContext, target: string) => Promise<Checked>;
  /** Changes nothing; throws `CommandFailed` with the host's message when the host refuses the plan. */
  readonly dryRun: (context: HelperContext, checked: Checked) => Promise<Plan>;
  readonly phrase: (checked: Checked, plan: Plan) => string;
  readonly preview: (checked: Checked, plan: Plan) => ConfirmationPreview;
  readonly identity: (checked: Checked, plan: Plan) => ConfirmationIdentity;
}

/** What `confirmation.issue` needs of an entry, its steps run in order. */
export interface ConfirmedOperation {
  prepare(context: HelperContext, target: string): Promise<PreparedConfirmation>;
}

export interface PreparedConfirmation {
  readonly phrase: string;
  readonly preview: ConfirmationPreview;
  readonly identity: ConfirmationIdentity;
}

function confirmed<Checked, Plan>(steps: ConfirmedSteps<Checked, Plan>): ConfirmedOperation {
  return {
    async prepare(context, target) {
      const checked = await steps.check(context, target);
      const plan = await steps.dryRun(context, checked);
      return { phrase: steps.phrase(checked, plan), preview: steps.preview(checked, plan), identity: steps.identity(checked, plan) };
    },
  };
}

/** A dataset destroy's dry run: everything that goes, by kind, and the bytes freed. */
export interface DatasetDestroyPlan {
  readonly goes: DestroyGoes;
  readonly reclaimBytes: number;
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

/** `dataset.destroy`: the dataset-target checks, `zfs destroy -nvp -r`, and the full name as the phrase. */
export const datasetDestroySteps: ConfirmedSteps<KnownDataset, DatasetDestroyPlan> = {
  check: (context, target) => context.datasetTargets.filesystemTarget(target),
  dryRun: async (context, { dataset }) => {
    const outcome = await context.ports.fileSystem.destroy(dataset.name, { dryRun: true });
    if (!outcome.ok) throw new HelperFailure("CommandFailed", outcome.message ?? `${dataset.name} can't be destroyed.`);
    return { goes: groupGoes(outcome.candidates), reclaimBytes: outcome.reclaimBytes };
  },
  phrase: ({ dataset }) => dataset.name,
  preview: ({ dataset }, { goes, reclaimBytes }) => ({ operation: "dataset.destroy", dataset: dataset.name, goes, reclaimBytes }),
  identity: (checked, { goes }) => ({ target: datasetIdentityTarget(checked), goes: [...goes.datasets, ...goes.zvols, ...goes.snapshots] }),
};

/** Every operation `confirmation.issue` issues for. Another one adds its entry here and its preview to the contract. */
export const confirmedOperations: { readonly [Operation in ConfirmationOperation]: ConfirmedOperation } = {
  "dataset.destroy": confirmed(datasetDestroySteps),
};

export interface ConfirmedJournalLine {
  readonly operation: string;
  /** As the request names it. */
  readonly target: string;
  /** The target's identity, once the checks found it. */
  readonly identity: string | undefined;
  readonly confirmationId: string | undefined;
}

/**
 * The journal line of a confirmed request or an issue (platform 0016): the operation, the target and its identity,
 * the confirmation id and the outcome. Never the typed text. The server's per-request line carries no arguments, so
 * this is the record the web process can't write to. `failed`: the host command ran and failed.
 */
export function journalConfirmed(logger: HelperLogger, line: ConfirmedJournalLine, outcome: "ok" | "failed"): void {
  if (outcome === "ok") logger.info({ ...line, outcome }, "confirmed operation");
  else logger.warn({ ...line, outcome }, "confirmed operation failed");
}

/** The journal line of a confirmed request or an issue that threw: refused by a check, or failed. */
export function journalConfirmedError(logger: HelperLogger, line: ConfirmedJournalLine, error: unknown): void {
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
    "confirmation.issue": async ({ operation, target }) => {
      const line = { operation: `confirmation.issue:${operation}`, target, identity: undefined, confirmationId: undefined };
      try {
        const prepared = await confirmedOperations[operation].prepare(context, target);
        const issued = confirmations.issue({ operation, target, ...prepared });
        journalConfirmed(logger, { ...line, identity: prepared.identity.target, confirmationId: issued.confirmationId }, "ok");
        return { confirmationId: issued.confirmationId, phrase: issued.phrase, preview: prepared.preview, expiresAt: issued.expiresAt };
      } catch (error) {
        journalConfirmedError(logger, line, error);
        throw error;
      }
    },
  };
}
