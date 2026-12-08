import type { ConfirmationPreview, DatasetSummary } from "@notlost/contracts";
import { useState } from "react";
import { TypedConfirmationDialog, type ConfirmOutcome } from "../confirmations/index.ts";
import { useEndBrowsingAsk } from "../datasets/index.ts";
import { AskDialog, errorCode } from "../disks/index.ts";
import { zvolErrorText } from "./zvol-labels.ts";
import { useDestroyZvol } from "./zvol-queries.ts";

export interface DestroyZvolDialogProps {
  readonly poolId: string;
  readonly zvol: DatasetSummary;
  /** Someone is browsing the Pool: ending the session is asked before the confirmation. */
  readonly browsing: boolean;
  /** Called with the preview of what went, once destroyed. */
  readonly onDestroyed: (preview: ConfirmationPreview) => void;
  readonly onClose: () => void;
}

/**
 * Destroy: the typed confirmation of `zvol.destroy`, the Zvol's full name as the phrase, its snapshots and the bytes
 * freed as the preview. A browsed Pool asks "End browsing and destroy?" first, and on a `browse-open` refusal, where
 * agreeing opens the confirmation again with a fresh preview, as each confirmation is used up by any request.
 */
export function DestroyZvolDialog({ poolId, zvol, browsing, onDestroyed, onClose }: DestroyZvolDialogProps) {
  const destroy = useDestroyZvol(poolId);
  const [endBrowsing, setEndBrowsing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const ask = useEndBrowsingAsk();
  const agree = () => {
    setEndBrowsing(true);
    setAttempt((count) => count + 1);
    ask.close();
  };
  const asking = ask.asking || (browsing && !endBrowsing);

  const confirm = async (confirmation: { id: string; typed: string }): Promise<ConfirmOutcome> => {
    try {
      await destroy.mutateAsync({ zvol: zvol.name, confirmation, ...(endBrowsing ? { endBrowsing: true } : {}) });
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
          request={{ operation: "zvol.destroy", target: zvol.name }}
          title={
            <>
              Destroy zvol <span className="font-mono">{zvol.name}</span>?
            </>
          }
          description="The zvol, its data and its snapshots are destroyed. This can't be undone."
          action="Destroy zvol"
          busyAction="Destroying…"
          noun="destroy"
          onConfirm={confirm}
          onDone={onDestroyed}
          onClose={onClose}
          errorText={(error) => zvolErrorText(zvol.name, error)}
        />
      )}
      <AskDialog
        action={{ ...ask.actionFor(agree, false), ask: asking ? "browse-open" : null, cancel: onClose }}
        verb="destroy"
        outcome="destroys the zvol once you confirm it"
        whose="this pool's"
      />
    </>
  );
}
