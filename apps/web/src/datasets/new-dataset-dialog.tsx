import type { DatasetSummary, NewDatasetProperties } from "@notlost/contracts";
import { Alert, Button, Dialog, Disclosure, Input, SelectMenu } from "@notlost/design-system";
import { useState } from "react";
import { errorCode, errorMessage } from "../disks/index.ts";
import { datasetErrorText, fullNameProblem, partProblem, pathBelowPool } from "./dataset-labels.ts";
import {
  bytesOf,
  compressionLabel,
  MOUNTPOINT_HINT,
  mountpointOf,
  PROPERTY_LABELS,
  propertyRefusalText,
  refusedProperty,
  type MountpointDraft,
  type SizeDraft,
} from "./dataset-property-labels.ts";
import { useCreateDataset, useDatasetProperties } from "./dataset-queries.ts";
import { CompressionSelect, MountpointField, PropertyRow, SizeField } from "./property-fields.tsx";

const INHERIT = "inherit";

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

/** What the Properties disclosure says while closed: which properties are set, or that all are inherited. */
function propertiesSummary(set: readonly string[]): string {
  return set.length === 0 ? "compression, quota and mountpoint: Inherit" : `${set.join(", ")} set`;
}

/**
 * New dataset: **Inside** and **Name**, checked as typed (ZFS name rules, not taken), and the full name under it, and
 * a Properties disclosure of compression, quota and mountpoint, each left as Inherit; only those set are sent. The
 * server's refusal shows in the dialog: a taken name or a refused property on its field, the rest in an alert.
 */
export function NewDatasetDialog({ poolId, datasets, inside: initialInside, onCreated, onClose }: NewDatasetDialogProps) {
  const [inside, setInside] = useState(initialInside);
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const [compression, setCompression] = useState(INHERIT);
  const [quota, setQuota] = useState<SizeDraft>({ amount: "", unit: "GB", empty: true });
  const [mountpoint, setMountpoint] = useState<MountpointDraft>({ path: "", empty: true });
  // The algorithms the host offers, read with the properties of the dataset it goes inside.
  const algorithms = useDatasetProperties(poolId, inside).data?.compressionAlgorithms ?? [];
  const inherited = datasets.find((dataset) => dataset.name === inside)?.compression ?? null;
  const create = useCreateDataset(poolId);
  const fullName = `${inside}/${name.trim()}`;
  const problem = partProblem(name.trim()) ?? fullNameProblem(fullName, datasets);
  const nameTaken = errorCode(create.error) === "name-taken";
  const nameError = touched && problem !== null ? problem : nameTaken ? "A dataset or zvol with this name already exists." : undefined;
  const filesystems = datasets.filter((dataset) => dataset.type === "filesystem");
  const quotaBytes = bytesOf(quota, "Inherit");
  const mountpointPath = mountpointOf(mountpoint, "Inherit");
  const properties: NewDatasetProperties = {
    ...(compression === INHERIT ? {} : { compression }),
    ...(quotaBytes.ok && quotaBytes.value !== null ? { quotaBytes: quotaBytes.value } : {}),
    ...(mountpointPath.ok && mountpointPath.value !== null ? { mountpoint: mountpointPath.value } : {}),
  };
  const set = (["compression", "quotaBytes", "mountpoint"] as const).filter((property) => properties[property] !== undefined);
  const refusedName = refusedProperty(create.error);
  const refused = refusedName === "compression" || refusedName === "quotaBytes" || refusedName === "mountpoint" ? refusedName : undefined;
  const errorOf = (property: keyof NewDatasetProperties, typed: string | undefined) =>
    typed ?? (property === refused ? (propertyRefusalText(create.error) ?? errorMessage(create.error)) : undefined);

  const submit = () => {
    setTouched(true);
    if (problem !== null || !quotaBytes.ok || !mountpointPath.ok) return;
    create.mutate({ name: fullName, ...(set.length === 0 ? {} : { properties }) }, { onSuccess: () => onCreated(fullName) });
  };

  const edit =
    <Value,>(setValue: (value: Value) => void) =>
    (value: Value) => {
      setValue(value);
      create.reset();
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
        <Disclosure
          title={
            <>
              Properties
              <span className="font-normal text-fg-3">
                · {propertiesSummary(set.map((property) => PROPERTY_LABELS[property].toLowerCase()))}
              </span>
            </>
          }
        >
          <div className="flex flex-col gap-4 pt-1">
            <PropertyRow label={PROPERTY_LABELS.compression} error={errorOf("compression", undefined)}>
              {(wiring) => (
                <CompressionSelect
                  wiring={wiring}
                  value={compression}
                  algorithms={algorithms}
                  kept={[]}
                  first={{ value: INHERIT, label: inherited === null ? "Inherit" : `Inherit (${compressionLabel(inherited)})` }}
                  onChange={edit(setCompression)}
                />
              )}
            </PropertyRow>
            <PropertyRow label={PROPERTY_LABELS.quotaBytes} error={errorOf("quotaBytes", quotaBytes.ok ? undefined : quotaBytes.problem)}>
              {(wiring) => (
                <SizeField
                  wiring={wiring}
                  label={PROPERTY_LABELS.quotaBytes}
                  draft={quota}
                  emptyLabel="Inherit"
                  onChange={edit(setQuota)}
                />
              )}
            </PropertyRow>
            <PropertyRow
              label={PROPERTY_LABELS.mountpoint}
              hint={MOUNTPOINT_HINT}
              error={errorOf("mountpoint", mountpointPath.ok ? undefined : mountpointPath.problem)}
            >
              {(wiring) => <MountpointField wiring={wiring} draft={mountpoint} emptyLabel="Inherit" onChange={edit(setMountpoint)} />}
            </PropertyRow>
          </div>
        </Disclosure>
        {create.isError && !nameTaken && refused === undefined && (
          <Alert tone="danger" title="Couldn't create the dataset">
            {datasetErrorText(create.error)}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}
