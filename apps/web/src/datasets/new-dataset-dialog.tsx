import type { DatasetSummary } from "@notlost/contracts";
import { Alert, Button, Dialog, Input, SelectMenu } from "@notlost/design-system";
import { useState } from "react";
import { errorCode } from "../disks/index.ts";
import { datasetErrorText, fullNameProblem, partProblem, pathBelowPool } from "./dataset-labels.ts";
import { useCreateDataset } from "./dataset-queries.ts";

export interface NewDatasetDialogProps {
  readonly poolId: string;
  /** The Pool's datasets and zvols in `zfs list` order; a new one goes inside a filesystem. */
  readonly datasets: readonly DatasetSummary[];
  /** The Dataset it goes inside, by full name: the row's when opened from a row, else the root dataset. */
  readonly inside: string;
  /** Called once the Dataset exists. */
  readonly onCreated: (name: string) => void;
  readonly onClose: () => void;
}

/**
 * New dataset: **Inside** and **Name**, checked as typed (ZFS name rules, not taken), and the full name under it.
 * Every property is inherited. The server's refusal shows in the dialog: a taken name on the field, the rest in an
 * alert.
 */
export function NewDatasetDialog({ poolId, datasets, inside: initialInside, onCreated, onClose }: NewDatasetDialogProps) {
  const [inside, setInside] = useState(initialInside);
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const create = useCreateDataset(poolId);
  const fullName = `${inside}/${name.trim()}`;
  const problem = partProblem(name.trim()) ?? fullNameProblem(fullName, datasets);
  const nameTaken = errorCode(create.error) === "name-taken";
  const nameError = touched && problem !== null ? problem : nameTaken ? "A dataset or zvol with this name already exists." : undefined;
  const filesystems = datasets.filter((dataset) => dataset.type === "filesystem");

  const submit = () => {
    setTouched(true);
    if (problem !== null) return;
    create.mutate({ name: fullName }, { onSuccess: () => onCreated(fullName) });
  };

  return (
    <Dialog
      title="New dataset"
      description="A dataset inside this pool. It takes its properties from the dataset it is in."
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" disabled={create.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="new-dataset" loading={create.isPending}>
            Create
          </Button>
        </>
      }
    >
      <form
        id="new-dataset"
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <SelectMenu
          label="Inside"
          options={filesystems.map((dataset) => ({ value: dataset.name, label: pathBelowPool(dataset.name) }))}
          value={inside}
          onChange={(value) => {
            setInside(value);
            create.reset();
          }}
        />
        <Input
          label="Name"
          required
          autoComplete="off"
          spellCheck={false}
          inputClassName="font-mono"
          value={name}
          maxLength={255}
          onChange={(event) => {
            setName(event.target.value);
            setTouched(true);
            create.reset();
          }}
          {...(nameError === undefined ? {} : { error: nameError })}
        />
        <p className="-mt-2 m-0 type-caption text-fg-3">
          Full name: <span className="font-mono break-all text-fg-2">{fullName}</span>
        </p>
        {create.isError && !nameTaken && (
          <Alert tone="danger" title="Couldn't create the dataset">
            {datasetErrorText(create.error)}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}
