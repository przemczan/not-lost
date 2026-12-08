import type { DatasetSummary } from "@notlost/contracts";
import { Alert, Button, Dialog, Input } from "@notlost/design-system";
import { useState } from "react";
import { AskDialog, errorCode } from "../disks/index.ts";
import { datasetErrorText, fullNameProblem, parentOf, partProblem, pathBelowPool } from "./dataset-labels.ts";
import { useRenameDataset } from "./dataset-queries.ts";
import { JobsWarning } from "./jobs-warning.tsx";
import { useEndBrowsingAsk } from "./use-end-browsing-ask.ts";

export interface RenameDatasetDialogProps {
  readonly poolId: string;
  /** The Pool's datasets and zvols in `zfs list` order, to check the new name. */
  readonly datasets: readonly DatasetSummary[];
  /** The Dataset renamed; never the root dataset. */
  readonly dataset: DatasetSummary;
  /** Someone is browsing the Pool: ending the session is asked before the rename is sent. */
  readonly browsing: boolean;
  /** A Zvol is renamed with its own wording, and a warning that its device path changes. */
  readonly kind?: "dataset" | "zvol";
  /** Called with the new full name once renamed. */
  readonly onRenamed: (name: string) => void;
  readonly onClose: () => void;
}

/** Why `path`, the new name below the Pool, can't be used, or null. */
function newPathProblem(path: string, pool: string, dataset: DatasetSummary, datasets: readonly DatasetSummary[]): string | null {
  if (path === "") return "Enter a name.";
  for (const part of path.split("/")) {
    const problem = partProblem(part);
    if (problem !== null) return part === "" ? "A name can't have an empty part between slashes." : problem;
  }
  if (path === dataset.path) return "Enter a new name.";
  if (path.startsWith(`${dataset.path}/`)) return "A dataset can't move inside itself.";
  const name = `${pool}/${path}`;
  const parent = parentOf(name) ?? pool;
  if (!datasets.some((item) => item.name === parent && item.type === "filesystem")) {
    return `There is no dataset ${pathBelowPool(parent)} to move it into.`;
  }
  return fullNameProblem(name, datasets);
}

/**
 * Rename: the new full name below the Pool, so a Dataset can move inside its Pool. Its Datasets, Zvols and snapshots
 * move with it, and its retention policies follow; sync jobs keep their folder, as the warning says. No typed
 * confirmation: a rename destroys nothing. A Zvol (`kind`) takes its snapshots along, and its `/dev/zvol/...` path
 * changes, which the dialog warns of.
 */
export function RenameDatasetDialog({
  poolId,
  datasets,
  dataset,
  browsing,
  kind = "dataset",
  onRenamed,
  onClose,
}: RenameDatasetDialogProps) {
  const pool = dataset.name.slice(0, dataset.name.indexOf("/"));
  const [path, setPath] = useState(dataset.path);
  const [touched, setTouched] = useState(false);
  const rename = useRenameDataset(poolId);
  const trimmed = path.trim();
  const newName = `${pool}/${trimmed}`;
  const problem = newPathProblem(trimmed, pool, dataset, datasets);
  const code = errorCode(rename.error);
  const nameTaken = code === "name-taken";
  const nameError = touched && problem !== null ? problem : nameTaken ? "A dataset or zvol with this name already exists." : undefined;

  const ask = useEndBrowsingAsk();

  const send = (endBrowsing: boolean) => {
    if (browsing && !endBrowsing) {
      ask.open();
      return;
    }
    rename.mutate(
      { dataset: dataset.name, newName, ...(endBrowsing ? { endBrowsing: true } : {}) },
      {
        onSuccess: () => {
          ask.close();
          onRenamed(newName);
        },
        onError: (error) => {
          if (errorCode(error) === "browse-open" && !endBrowsing) {
            // The ask takes over: the refusal is its question, not a failure to show once it is cancelled.
            rename.reset();
            ask.open();
          } else ask.close();
        },
      },
    );
  };

  const submit = () => {
    setTouched(true);
    if (problem === null) send(false);
  };

  return (
    <>
      <Dialog
        title={
          <>
            Rename {kind} <span className="font-mono">{dataset.name}</span>
          </>
        }
        description={kind === "zvol" ? "Its snapshots move with it." : "Its datasets, zvols and snapshots move with it."}
        onClose={onClose}
        actions={
          <>
            <Button variant="secondary" disabled={rename.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" form="rename-dataset" loading={rename.isPending && !ask.asking}>
              Rename
            </Button>
          </>
        }
      >
        <form
          id="rename-dataset"
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          {kind === "zvol" ? (
            <Alert tone="warning" title="Its device path changes">
              <span className="font-mono break-all">/dev/zvol/{dataset.name}</span> becomes{" "}
              <span className="font-mono break-all">/dev/zvol/{problem === null ? newName : "…"}</span>. Point whatever uses it, such as a
              VM or an iSCSI target, at the new path.
            </Alert>
          ) : (
            <JobsWarning dataset={dataset} />
          )}
          <Input
            label="New name"
            required
            autoComplete="off"
            spellCheck={false}
            inputClassName="font-mono"
            iconLeft={<span className="type-body-sm font-mono text-fg-3">{pool}/</span>}
            hint="The name below the pool: a slash moves it inside another dataset."
            value={path}
            onChange={(event) => {
              setPath(event.target.value);
              setTouched(true);
              rename.reset();
            }}
            {...(nameError === undefined ? {} : { error: nameError })}
          />
          {rename.isError && !nameTaken && (
            <Alert tone="danger" title={`Couldn't rename the ${kind}`}>
              {datasetErrorText(rename.error)}
            </Alert>
          )}
        </form>
      </Dialog>
      <AskDialog
        action={ask.actionFor(() => send(true), rename.isPending)}
        verb="rename"
        outcome={`renames the ${kind}`}
        whose="this pool's"
      />
    </>
  );
}
