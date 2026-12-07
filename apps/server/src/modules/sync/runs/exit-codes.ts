import type { RsyncRunResult, RunError, RunWarning } from "@notlost/contracts";
import { HelperError, HelperUnavailable } from "../../../helper/index.ts";
import { messageOf } from "./helper-calls.ts";

/** How the copy part of a run ended. */
export type CopyOutcome =
  | { readonly status: "succeeded"; readonly warning: RunWarning | null }
  | { readonly status: "failed"; readonly error: RunError }
  | { readonly status: "cancelled" };

/** rsync's documented exit codes, besides 0, 23 and 24 which a run reads on its own. */
const RSYNC_EXIT_MEANINGS: Readonly<Record<number, string>> = {
  1: "a syntax or usage error",
  2: "a protocol incompatibility",
  3: "an error selecting the input and output files",
  5: "an error starting the client-server protocol",
  10: "an error in socket I/O",
  11: "an error in file I/O",
  12: "an error in the rsync protocol data stream",
  13: "an error with program diagnostics",
  14: "an error in the IPC code",
  20: "a signal stopped it",
  21: "waitpid() returned an error",
  22: "it could not allocate memory",
  25: "the --max-delete limit stopped deletions",
  30: "a timeout in sending or receiving data",
  35: "a timeout waiting for the daemon connection",
};

export const INTERRUPTED: RunError = {
  code: "interrupted",
  message: "The copy stopped without being cancelled here, such as when the helper or the host restarted.",
};

const failed = (error: RunError): CopyOutcome => ({ status: "failed", error });

function exitMessage(exitCode: number | null): string {
  if (exitCode === null) return "rsync ended without an exit code.";
  const meaning = RSYNC_EXIT_MEANINGS[exitCode];
  return meaning === undefined ? `rsync stopped with exit code ${exitCode}.` : `rsync stopped with exit code ${exitCode}: ${meaning}.`;
}

/** Sync 0005: what a finished rsync means for the run. Only a cancel the server asked for is `cancelled`. */
export function interpretRsyncResult(result: RsyncRunResult, cancelRequested: boolean): CopyOutcome {
  if (result.failure !== null) return failed({ code: "rsync-failed", message: result.failure.message });
  if (result.cancelled) return cancelRequested ? { status: "cancelled" } : failed(INTERRUPTED);
  switch (result.exitCode) {
    case 0:
      return { status: "succeeded", warning: null };
    case 24:
      return {
        status: "succeeded",
        warning: { code: "files-vanished", message: "Some files vanished from the share while they were copied." },
      };
    case 23:
      // A partial copy is a failure, so no snapshot keeps it as if it were whole.
      return failed({ code: "partial-transfer", message: "Some files could not be copied. The log lists them." });
    default:
      return failed({ code: "rsync-failed", message: exitMessage(result.exitCode) });
  }
}

/** A refused or failed `rsync.start`. */
export function interpretStartError(error: unknown): CopyOutcome {
  if (error instanceof HelperError && error.code === "NotAllowed" && error.reason === "source-empty") {
    return failed({ code: "source-empty", message: error.message });
  }
  if (error instanceof HelperUnavailable) return failed({ code: "helper-unavailable", message: "The helper cannot be reached." });
  return failed({ code: "rsync-failed", message: messageOf(error) });
}
