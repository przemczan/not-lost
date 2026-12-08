import type { DatasetSummary } from "@notlost/contracts";
import { Alert, Button, Dialog, Input, SelectMenu } from "@notlost/design-system";
import { useState } from "react";
import { errorMessage } from "../disks/index.ts";
import { datasetCount, datasetPath, listOfNames } from "./snapshot-labels.ts";
import { useTakeSnapshot } from "./snapshot-queries.ts";

export const LABEL_MAX = 200;

const DATASET_MISSING = "Choose a dataset.";

export interface TakeSnapshotDialogProps {
  poolId: string;
  /** The pool's datasets, parents first; undefined while they load. */
  datasets: readonly DatasetSummary[] | undefined;
  /** The scope's dataset, filled in; null in the whole pool, where the field starts empty. */
  dataset: string | null;
  onClose: () => void;
}

/** What a snapshot of `chosen` covers besides it, as the Dataset field's hint says it (snapshots 0005). */
function coverageHint(datasets: readonly DatasetSummary[], chosen: string | null): string | undefined {
  const root = datasets.find((dataset) => dataset.path === "");
  if (chosen === null) {
    return root === undefined ? undefined : `The pool itself, ${root.name}, covers all ${datasetCount(datasets.length)}.`;
  }
  if (chosen === root?.name) return `Covers all ${datasetCount(datasets.length)}.`;
  const below = datasets.filter((dataset) => dataset.name.startsWith(`${chosen}/`)).map((dataset) => datasetPath(dataset.name));
  if (below.length === 0) return "It has no datasets below it.";
  return `Also covers ${datasetCount(below.length)} below it: ${listOfNames(below)}.`;
}

/**
 * Take snapshot: a snapshot of one dataset, recursive over the datasets below it, with an optional label. The whole
 * pool has none of its own: picking the root dataset covers the Pool. It needs the Pool imported.
 */
export function TakeSnapshotDialog({ poolId, datasets, dataset: scope, onClose }: TakeSnapshotDialogProps) {
  const [dataset, setDataset] = useState<string | null>(scope);
  const [label, setLabel] = useState("");
  const [showErrors, setShowErrors] = useState(false);
  const take = useTakeSnapshot(poolId);
  const datasetError = showErrors && dataset === null ? DATASET_MISSING : undefined;
  const hint = datasets === undefined ? undefined : coverageHint(datasets, dataset);

  const submit = () => {
    setShowErrors(true);
    if (dataset === null) return;
    const trimmed = label.trim();
    take.mutate({ dataset, ...(trimmed === "" ? {} : { label: trimmed }) }, { onSuccess: onClose });
  };

  return (
    <Dialog
      title="Take snapshot"
      description="A snapshot of one dataset and the datasets below it, as they are now. Retention never removes it."
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="take-snapshot" loading={take.isPending}>
            Take snapshot
          </Button>
        </>
      }
    >
      <form
        id="take-snapshot"
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <SelectMenu
          label="Dataset"
          required
          placeholder={datasets === undefined ? "Loading datasets…" : "Choose a dataset"}
          options={(datasets ?? []).map((item) => ({ value: item.name, label: datasetPath(item.name) }))}
          value={dataset ?? ""}
          onChange={(value) => {
            setDataset(value);
            take.reset();
          }}
          {...(hint === undefined ? {} : { hint })}
          {...(datasetError === undefined ? {} : { error: datasetError })}
        />
        <Input
          label="Label"
          hint="Optional. It shows above the snapshot's name."
          placeholder="For example, Before photo reorg"
          value={label}
          maxLength={LABEL_MAX}
          onChange={(event) => setLabel(event.target.value)}
        />
        {take.isError && (
          <Alert
            tone="danger"
            title="Couldn't take the snapshot"
            action={
              <Button variant="secondary" size="sm" loading={take.isPending} onClick={submit}>
                Try again
              </Button>
            }
          >
            {errorMessage(take.error)}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}
