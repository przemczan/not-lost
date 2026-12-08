import type { ConfirmationArgument, DatasetSummary } from "@notlost/contracts";
import { Alert, Button, Dialog } from "@notlost/design-system";
import { useState } from "react";
import { TypedConfirmationDialog, type ConfirmOutcome } from "../confirmations/index.ts";
import { PropertyRow, useEndBrowsingAsk } from "../datasets/index.ts";
import { AskDialog, errorCode, formatSize } from "../disks/index.ts";
import { SizeInput, sizeAmountOf, type SizeAmount } from "../ui/index.ts";
import { INVALID_SIZE_TEXT, SAME_SIZE_TEXT, showsSize, ZVOL_SIZE_HINT, zvolErrorText, zvolSizeOf } from "./zvol-labels.ts";
import { useResizeZvol } from "./zvol-queries.ts";

export interface ResizeZvolDialogProps {
  readonly poolId: string;
  readonly zvol: DatasetSummary;
  /** Someone is browsing the Pool: a shrink asks to end the session before its confirmation. */
  readonly browsing: boolean;
  /** Called with the new size once resized. */
  readonly onResized: (sizeBytes: number) => void;
  readonly onClose: () => void;
}

/** What a smaller size warns of: the data past the new end goes, and NotLost can't see what holds the device. */
function ShrinkWarning() {
  return (
    <Alert tone="warning" title="Shrinking loses the data past the new end.">
      Whatever uses this zvol must be shrunk first. NotLost can't see whether a VM or an iSCSI target holds it open.
    </Alert>
  );
}

/**
 * Resize: the size now and **New size**. A larger size saves with **Resize**, no confirmation: growing destroys
 * nothing. A smaller size warns and turns the button into **Shrink…**, which opens the typed confirmation of
 * `zvol.resize` for that size; a browsed Pool asks to end browsing first, as Destroy does.
 */
export function ResizeZvolDialog({ poolId, zvol, browsing, onResized, onClose }: ResizeZvolDialogProps) {
  const now = zvol.sizeBytes ?? 0;
  const [size, setSize] = useState<SizeAmount>(() => sizeAmountOf(now));
  // The size a shrink is being confirmed for; null while the size is edited.
  const [shrinkTo, setShrinkTo] = useState<number | null>(null);
  const [endBrowsing, setEndBrowsing] = useState(false);
  // A new confirmation each time the ask is agreed to: the dialog asks for its preview on open.
  const [attempt, setAttempt] = useState(0);
  const ask = useEndBrowsingAsk();
  const resize = useResizeZvol(poolId);
  const parsed = zvolSizeOf(size);
  const same = showsSize(size, now) || (parsed.ok && parsed.value === now);
  const shrinking = !same && parsed.ok && parsed.value < now;
  const code = errorCode(resize.error);
  const sizeError = same
    ? SAME_SIZE_TEXT
    : !parsed.ok
      ? parsed.problem
      : code === "invalid-size"
        ? INVALID_SIZE_TEXT
        : code === "same-size"
          ? SAME_SIZE_TEXT
          : undefined;
  const failed = resize.isError && code !== "invalid-size" && code !== "same-size";

  const backToEdit = () => {
    ask.close();
    setEndBrowsing(false);
    setShrinkTo(null);
    resize.reset();
  };

  const submit = () => {
    if (!parsed.ok || same) return;
    if (shrinking) {
      resize.reset();
      setShrinkTo(parsed.value);
      return;
    }
    const sizeBytes = parsed.value;
    resize.mutate({ zvol: zvol.name, sizeBytes }, { onSuccess: () => onResized(sizeBytes) });
  };

  if (shrinkTo !== null) {
    const asking = ask.asking || (browsing && !endBrowsing);
    const confirm = async (confirmation: ConfirmationArgument): Promise<ConfirmOutcome> => {
      try {
        await resize.mutateAsync({ zvol: zvol.name, sizeBytes: shrinkTo, confirmation, ...(endBrowsing ? { endBrowsing: true } : {}) });
        return undefined;
      } catch (error) {
        if (errorCode(error) !== "browse-open" || endBrowsing) throw error;
        ask.open();
        return "taken-over";
      }
    };
    return (
      <>
        {!asking && (
          <TypedConfirmationDialog
            key={attempt}
            request={{ operation: "zvol.resize", target: zvol.name, sizeBytes: shrinkTo }}
            title={
              <>
                Shrink zvol <span className="font-mono">{zvol.name}</span>?
              </>
            }
            description={`It shrinks from ${formatSize(now)} to ${formatSize(shrinkTo)}, and the data past the new end is lost. This can't be undone.`}
            action="Shrink zvol"
            busyAction="Shrinking…"
            noun="shrink"
            warning={<ShrinkWarning />}
            onConfirm={confirm}
            onDone={() => onResized(shrinkTo)}
            onClose={backToEdit}
            errorText={(error) => zvolErrorText(zvol.name, error)}
          />
        )}
        <AskDialog
          action={{
            ...ask.actionFor(() => {
              setEndBrowsing(true);
              setAttempt((count) => count + 1);
              ask.close();
            }, false),
            ask: asking ? "browse-open" : null,
            cancel: backToEdit,
          }}
          verb="shrink"
          outcome="shrinks the zvol once you confirm it"
          whose="this pool's"
        />
      </>
    );
  }

  return (
    <Dialog
      title={
        <>
          Resize zvol <span className="font-mono">{zvol.name}</span>
        </>
      }
      description={
        <>
          Size now: <strong className="text-fg-1">{formatSize(now)}</strong>
          {zvol.sparse === true && " (thin provisioned)"}
        </>
      }
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" disabled={resize.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="resize-zvol"
            variant={shrinking ? "danger" : "primary"}
            disabled={!parsed.ok || same}
            loading={resize.isPending}
          >
            {shrinking ? "Shrink…" : "Resize"}
          </Button>
        </>
      }
    >
      <form
        id="resize-zvol"
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <PropertyRow label="New size" hint={ZVOL_SIZE_HINT} error={sizeError}>
          {(wiring) => (
            <SizeInput
              {...wiring}
              label="New size"
              value={size}
              onChange={(value) => {
                setSize(value);
                resize.reset();
              }}
            />
          )}
        </PropertyRow>
        {shrinking && <ShrinkWarning />}
        {failed && (
          <Alert tone="danger" title="Couldn't resize the zvol">
            {zvolErrorText(zvol.name, resize.error)}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}
