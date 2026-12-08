import type { DatasetSummary } from "@notlost/contracts";
import { Alert, Button, Checkbox, Dialog, Input, SelectMenu } from "@notlost/design-system";
import { useState } from "react";
import { fullNameProblem, partProblem, pathBelowPool, PropertyRow } from "../datasets/index.ts";
import { errorCode } from "../disks/index.ts";
import { SizeInput, type SizeAmount } from "../ui/index.ts";
import { INVALID_SIZE_TEXT, ZVOL_SIZE_HINT, zvolErrorText, zvolSizeOf } from "./zvol-labels.ts";
import { useCreateZvol } from "./zvol-queries.ts";

export interface NewZvolDialogProps {
  readonly poolId: string;
  /** The Pool's datasets and zvols in `zfs list` order; a new zvol goes inside a filesystem. */
  readonly datasets: readonly DatasetSummary[];
  /** The Dataset it goes inside at first, by full name: the root dataset. */
  readonly inside: string;
  /** Called with the full name once the Zvol exists. */
  readonly onCreated: (name: string) => void;
  readonly onClose: () => void;
}

/** What the Thin provisioned box says under it (devices 0010). */
export const THIN_HINT = "Space is used only as data is written, so the pool can run out of space under it.";

/**
 * New zvol: **Inside** (one of the Pool's filesystems), **Name**, checked as typed, with the full name under it,
 * **Size** in GB or TB rounded down to a whole MiB, and **Thin provisioned**. A taken name and a refused size show on
 * their fields, the rest (such as the host's "out of space") in an alert.
 */
export function NewZvolDialog({ poolId, datasets, inside: initialInside, onCreated, onClose }: NewZvolDialogProps) {
  const [inside, setInside] = useState(initialInside);
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);
  const [size, setSize] = useState<SizeAmount>({ amount: "", unit: "GB" });
  const [sizeTouched, setSizeTouched] = useState(false);
  const [sparse, setSparse] = useState(false);
  const create = useCreateZvol(poolId);
  const fullName = `${inside}/${name.trim()}`;
  const problem = partProblem(name.trim()) ?? fullNameProblem(fullName, datasets);
  const code = errorCode(create.error);
  const nameTaken = code === "name-taken";
  const sizeRefused = code === "invalid-size";
  const nameError = touched && problem !== null ? problem : nameTaken ? "A dataset or zvol with this name already exists." : undefined;
  const sizeBytes = zvolSizeOf(size);
  const sizeError = sizeTouched && !sizeBytes.ok ? sizeBytes.problem : sizeRefused ? INVALID_SIZE_TEXT : undefined;
  const filesystems = datasets.filter((dataset) => dataset.type === "filesystem");

  const submit = () => {
    setTouched(true);
    setSizeTouched(true);
    if (problem !== null || !sizeBytes.ok) return;
    create.mutate({ name: fullName, sizeBytes: sizeBytes.value, sparse }, { onSuccess: () => onCreated(fullName) });
  };

  return (
    <Dialog
      title="New zvol"
      description="A block device of a fixed size inside this pool, such as a VM's disk."
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" disabled={create.isPending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="new-zvol" loading={create.isPending}>
            Create
          </Button>
        </>
      }
    >
      <form
        id="new-zvol"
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
        <PropertyRow label="Size" hint={ZVOL_SIZE_HINT} error={sizeError}>
          {(wiring) => (
            <SizeInput
              {...wiring}
              label="Size"
              value={size}
              onChange={(value) => {
                setSize(value);
                setSizeTouched((was) => was || value.amount.trim() !== "");
                create.reset();
              }}
            />
          )}
        </PropertyRow>
        <Checkbox label="Thin provisioned" description={THIN_HINT} checked={sparse} onChange={setSparse} />
        {create.isError && !nameTaken && !sizeRefused && (
          <Alert tone="danger" title="Couldn't create the zvol">
            {zvolErrorText(fullName, create.error)}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}
