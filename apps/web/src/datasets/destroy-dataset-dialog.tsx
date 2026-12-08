import type { ConfirmationPreview, DatasetSummary } from "@notlost/contracts";
import { useState } from "react";
import { TypedConfirmationDialog, type ConfirmOutcome } from "../confirmations/index.ts";
import { AskDialog, errorCode } from "../disks/index.ts";
import { datasetErrorText } from "./dataset-labels.ts";
import { useDestroyDataset } from "./dataset-queries.ts";
import { JobsWarning } from "./jobs-warning.tsx";
import { useEndBrowsingAsk } from "./use-end-browsing-ask.ts";

export interface DestroyDatasetDialogProps {
  readonly poolId: string;
  /** The Dataset destroyed; never the root dataset, which goes with the Pool. */
  readonly dataset: DatasetSummary;
  /** Someone is browsing the Pool: ending the session is asked before the confirmation. */
  readonly browsing: boolean;
  /** Called with the preview of what went, once destroyed. */
  readonly onDestroyed: (preview: ConfirmationPreview) => void;
  readonly onClose: () => void;
}

/**
 * Destroy: the typed confirmation of `dataset.destroy`, with the sync jobs copying under it in a warning. A browsed
 * Pool asks "End browsing and destroy?" first. Each confirmation is used up by any request, so when the server says
 * `browse-open` after all, the ask comes up and agreeing opens the confirmation again with a fresh preview.
 */
export function DestroyDatasetDialog({ poolId, dataset, browsing, onDestroyed, onClose }: DestroyDatasetDialogProps) {
  const destroy = useDestroyDataset(poolId);
  const [endBrowsing, setEndBrowsing] = useState(false);
  // A new confirmation each time the ask is agreed to: the dialog asks for its preview on open.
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
      await destroy.mutateAsync({ dataset: dataset.name, confirmation, ...(endBrowsing ? { endBrowsing: true } : {}) });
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
          request={{ operation: "dataset.destroy", target: dataset.name }}
          title={
            <>
              Destroy dataset <span className="font-mono">{dataset.name}</span>?
            </>
          }
          description="The dataset, everything inside it and their snapshots are destroyed. This can't be undone."
          action="Destroy dataset"
          busyAction="Destroying…"
          noun="destroy"
          warning={<JobsWarning dataset={dataset} />}
          onConfirm={confirm}
          onDone={onDestroyed}
          onClose={onClose}
          errorText={datasetErrorText}
        />
      )}
      <AskDialog
        action={{ ...ask.actionFor(agree, false), ask: asking ? "browse-open" : null, cancel: onClose }}
        verb="destroy"
        outcome="destroys the dataset once you confirm it"
        whose="this pool's"
      />
    </>
  );
}
