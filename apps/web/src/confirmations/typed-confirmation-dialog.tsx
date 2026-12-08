import type { ConfirmationArgument, ConfirmationPreview, IssueConfirmationBody, IssuedConfirmation } from "@notlost/contracts";
import { Alert, Badge, Button, Dialog, Icon, Input } from "@notlost/design-system";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type * as React from "react";
import { errorCode, errorMessage } from "../disks/index.ts";
import { ApiError } from "../fetch-json.ts";
import { formatClock } from "../ui/index.ts";
import { previewHeading, renderConfirmationPreview } from "./confirmation-previews.tsx";
import { useIssueConfirmation } from "./confirmation-queries.ts";

/**
 * What `onConfirm` answers: nothing once the operation is done, or `"taken-over"` when the caller handled a refusal
 * itself (it closes or replaces the dialog, such as to ask "End browsing?"), so the dialog shows neither done nor
 * failed. A rejection is the operation's refusal or failure.
 */
export type ConfirmOutcome = void | "taken-over";

export interface TypedConfirmationDialogProps {
  /** The operation and its target, as the helper is asked for a confirmation; one is asked for on open. */
  readonly request: IssueConfirmationBody;
  /** A question naming the target: "Destroy dataset `tank/pve`?". */
  readonly title: React.ReactNode;
  /** One sentence on what happens and that it can't be undone. */
  readonly description: React.ReactNode;
  /** The danger button: "Destroy dataset". */
  readonly action: string;
  /** The button while the operation runs: "Destroying…". */
  readonly busyAction: string;
  /** The operation as a noun for the footnote and a failure: "destroy" ("The destroy is written to the audit log."). */
  readonly noun: string;
  /** A warning above the preview, such as the sync jobs copying under a Dataset. */
  readonly warning?: React.ReactNode;
  /** What goes, by the preview's operation; the shared table of previews when left out. */
  readonly renderPreview?: (preview: ConfirmationPreview) => React.ReactNode;
  /** Runs the operation with the confirmation; see `ConfirmOutcome`. */
  readonly onConfirm: (confirmation: ConfirmationArgument) => Promise<ConfirmOutcome>;
  /** The operation is done: the caller closes the dialog and shows a Toast of what went, from the preview. */
  readonly onDone: (preview: ConfirmationPreview) => void;
  readonly onClose: () => void;
  /** What a refusal or failure says; the server's message when left out. */
  readonly errorText?: (error: unknown) => string;
}

/** The refusals of the target, before any preview or when the operation is sent: only Close is left. */
const TARGET_REFUSALS = new Set(["target-in-use", "target-system"]);

/** What changed and is shown with a fresh preview. */
type Notice = "mismatch" | "stale" | null;

type Phase =
  | { readonly kind: "loading"; readonly notice: Notice }
  | { readonly kind: "ready"; readonly issued: IssuedConfirmation; readonly notice: Notice }
  | { readonly kind: "load-failed"; readonly error: unknown }
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "expired"; readonly issued: IssuedConfirmation }
  | { readonly kind: "working"; readonly issued: IssuedConfirmation }
  | { readonly kind: "failed"; readonly issued: IssuedConfirmation; readonly error: unknown };

/**
 * A failure the host ran the command for, answered 502: its audit entry is written (platform 0016). A 503 (the helper
 * out of reach) or a 500 ran nothing, so it has none.
 */
const isLogged = (error: unknown) => error instanceof ApiError && error.status === 502;

const SYSTEM_TEXT = "This holds the system. NotLost never touches it.";

/**
 * The typed confirmation of a destructive operation (platform 0016): the helper's preview of what goes, the phrase to
 * type, and the danger button, enabled once the trimmed text equals the phrase exactly. The screen checks the text
 * only to enable the button; the helper decides. Each confirmation is used up by any request, so a mismatch, a stale
 * preview and a failure ask for a fresh one.
 */
export function TypedConfirmationDialog({
  request,
  title,
  description,
  action,
  busyAction,
  noun,
  warning,
  renderPreview = renderConfirmationPreview,
  onConfirm,
  onDone,
  onClose,
  errorText = errorMessage,
}: TypedConfirmationDialogProps) {
  const inputId = useId();
  const formId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const issue = useIssueConfirmation();
  const [phase, setPhase] = useState<Phase>({ kind: "loading", notice: null });
  const [typed, setTyped] = useState("");
  const [lastPhrase, setLastPhrase] = useState("");
  const issueMutate = issue.mutate;

  const refusalText = useCallback((error: unknown) => (errorCode(error) === "target-system" ? SYSTEM_TEXT : errorText(error)), [errorText]);

  /** Asks for a fresh confirmation; a mismatch keeps the typed text for its field error, anything else clears it. */
  const fetchPreview = useCallback(
    (notice: Notice) => {
      if (notice !== "mismatch") setTyped("");
      setPhase({ kind: "loading", notice });
      issueMutate(request, {
        onSuccess: (issued) => {
          setLastPhrase(issued.phrase);
          setPhase({ kind: "ready", issued, notice });
        },
        onError: (error) =>
          setPhase(
            TARGET_REFUSALS.has(errorCode(error) ?? "") ? { kind: "refused", message: refusalText(error) } : { kind: "load-failed", error },
          ),
      });
    },
    [issueMutate, request, refusalText],
  );

  // One confirmation on open; the request is the dialog's for its whole life.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    fetchPreview(null);
  }, [fetchPreview]);

  // The 5 minutes pass while it is shown: the confirmation expires as the helper would say.
  const readyIssued = phase.kind === "ready" ? phase.issued : null;
  useEffect(() => {
    if (readyIssued === null) return undefined;
    const left = Date.parse(readyIssued.expiresAt) - Date.now();
    const timer = setTimeout(
      () => {
        setTyped("");
        setPhase({ kind: "expired", issued: readyIssued });
      },
      Math.max(0, left),
    );
    return () => clearTimeout(timer);
  }, [readyIssued]);

  const issued = "issued" in phase ? phase.issued : null;
  const matches = issued !== null && typed.trim() === issued.phrase;
  const ready = phase.kind === "ready";
  const working = phase.kind === "working";

  const submit = () => {
    if (!ready || !matches) return;
    const current = phase.issued;
    setPhase({ kind: "working", issued: current });
    onConfirm({ id: current.confirmationId, typed: typed.trim() }).then(
      (outcome) => {
        if (outcome !== "taken-over") onDone(current.preview);
      },
      (error: unknown) => {
        const code = errorCode(error);
        if (code === "confirmation-mismatch") fetchPreview("mismatch");
        else if (code === "confirmation-stale") fetchPreview("stale");
        else if (code === "confirmation-expired" || code === "confirmation-required") {
          setTyped("");
          setPhase({ kind: "expired", issued: current });
        } else if (TARGET_REFUSALS.has(code ?? "")) setPhase({ kind: "refused", message: refusalText(error) });
        else setPhase({ kind: "failed", issued: current, error });
      },
    );
  };

  const notice = phase.kind === "loading" || phase.kind === "ready" ? phase.notice : null;
  // While a fresh preview loads, the last phrase stays shown; before the first, none is.
  const phrase = issued?.phrase ?? lastPhrase;
  const fieldError = notice === "mismatch" ? `That doesn't match. Type ${phrase} exactly.` : undefined;

  const footer =
    phase.kind === "refused" ? (
      <Button variant="secondary" onClick={onClose}>
        Close
      </Button>
    ) : (
      <>
        <Button variant="secondary" disabled={working} onClick={onClose}>
          Cancel
        </Button>
        {phase.kind === "expired" ? (
          <Button variant="secondary" onClick={() => fetchPreview(null)}>
            Show a fresh preview
          </Button>
        ) : phase.kind === "failed" || phase.kind === "load-failed" ? (
          <Button variant="secondary" onClick={() => fetchPreview(null)}>
            Try again
          </Button>
        ) : (
          <Button variant="danger" type="submit" form={formId} disabled={!ready || !matches} loading={working}>
            {working ? busyAction : action}
          </Button>
        )}
      </>
    );

  return (
    <Dialog
      tone="danger"
      title={title}
      description={description}
      // Working: Cancel and closing wait for the operation's answer.
      {...(working ? {} : { onClose })}
      actions={footer}
      width={560}
      initialFocus={inputRef}
    >
      {phase.kind === "refused" ? (
        <Alert tone="danger">{phase.message}</Alert>
      ) : (
        <form
          id={formId}
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {warning}
          {notice === "stale" && <Alert tone="warning">What would go has changed. Check the new preview and type the name again.</Alert>}
          {phase.kind === "loading" && (
            <output className="flex items-center gap-2 type-body text-fg-2">
              <Icon name="loader-circle" className="animate-spin" />
              <span>Checking what would go…</span>
            </output>
          )}
          {phase.kind === "load-failed" && (
            <Alert tone="danger" title="Couldn't check what would go">
              {errorText(phase.error)}
            </Alert>
          )}
          {phase.kind === "failed" && (
            <Alert tone="danger" title={`The ${noun} failed`}>
              {isLogged(phase.error) && <span className="block">The audit log has the entry.</span>}
              <span className="block font-mono">{errorText(phase.error)}</span>
            </Alert>
          )}
          {issued !== null && phase.kind !== "failed" && phase.kind !== "expired" && (
            <div className="flex flex-col gap-3 rounded-card border border-solid border-border bg-surface-sunken p-3">
              <h3 className="m-0 type-label text-fg-1">{previewHeading(issued.preview.operation)}</h3>
              {renderPreview(issued.preview)}
            </div>
          )}
          {phase.kind !== "failed" && phase.kind !== "load-failed" && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={inputId} className="flex flex-wrap items-center gap-1.5 type-label text-fg-1">
                Type {phrase !== "" && <Badge mono>{phrase}</Badge>} to confirm
              </label>
              <Input
                ref={inputRef}
                id={inputId}
                value={typed}
                inputClassName="font-mono"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                disabled={phase.kind === "loading" || phase.kind === "expired"}
                readOnly={working}
                onChange={(event) => {
                  setTyped(event.target.value);
                  // The field error stays until the text changes.
                  if (phase.kind === "ready" && phase.notice === "mismatch") setPhase({ ...phase, notice: null });
                }}
                {...(fieldError === undefined ? {} : { error: fieldError })}
              />
            </div>
          )}
          {phase.kind === "expired" ? (
            <output className="m-0 flex items-center gap-1.5 type-body-sm text-warning-fg">
              <Icon name="triangle-alert" size={14} />
              This confirmation expired.
            </output>
          ) : phase.kind === "loading" && notice === "mismatch" ? (
            <p className="m-0 type-body-sm text-fg-3">Getting a fresh preview, as each confirmation is used once.</p>
          ) : (
            issued !== null &&
            phase.kind !== "failed" && (
              <p className="m-0 type-body-sm text-fg-3">
                This confirmation expires at {formatClock(issued.expiresAt)}, 5 minutes after it was shown. The {noun} is written to the
                audit log.
              </p>
            )
          )}
        </form>
      )}
    </Dialog>
  );
}
