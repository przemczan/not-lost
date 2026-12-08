import type { DiskAddition, DiskPreparation } from "@notlost/contracts";
import { Alert, Button, Input } from "@notlost/design-system";
import { useState } from "react";
import { RouterButtonLink } from "../../ui/index.ts";
import { formatSize } from "../format-bytes.ts";
import { errorCode, errorMessage } from "../use-disk-action.ts";
import { diskName, placeLabel, plural } from "./prepare-labels.ts";
import { useAddPreparedDisk } from "./prepare-queries.ts";
import { type BackOut, StepCard, Working } from "./step-card.tsx";

const LABEL_MISSING = "Enter a label.";

/** Add disk's refusals, as its dialog names them. */
function refusalTitle(addition: DiskAddition): string {
  switch (addition.refusal?.code) {
    case "no-pool":
      return "No pool found on this disk";
    case "unsupported-layout":
      return "This pool's layout isn't supported";
    case "pool-already-added":
      return "A pool on this disk is already added";
    case "already-added":
      return "This disk is already added";
    default:
      return "Couldn't add the disk";
  }
}

export interface AddStepProps {
  readonly preparation: DiskPreparation;
  readonly backOut: BackOut;
}

/** Add disk: a Label and what is added, then Add disk as the Add disk dialog does, without the wake. */
export function AddStep({ preparation, backOut }: AddStepProps) {
  const add = useAddPreparedDisk(preparation.busId);
  const addition = preparation.addition;
  const [label, setLabel] = useState(addition?.label ?? "");
  const [labelError, setLabelError] = useState<string | null>(null);
  const running = add.isPending || addition?.status === "running" || addition?.status === "found";
  const pools = preparation.pools.filter((pool) => pool.status === "created");

  const submit = () => {
    const trimmed = label.trim();
    if (trimmed === "") {
      setLabelError(LABEL_MISSING);
      return;
    }
    setLabelError(null);
    add.mutate(
      { label: trimmed },
      {
        onError: (error) => {
          const code = errorCode(error);
          if (code === "label-in-use" || code === "label-missing") setLabelError(errorMessage(error));
        },
      },
    );
  };

  if (addition?.status === "added" && addition.diskId !== null) {
    const diskId = encodeURIComponent(addition.diskId);
    return (
      <StepCard
        step="add"
        backOut={{ note: "The disk is added: NotLost keeps it safe now.", onCancel: null }}
        actions={
          <>
            <RouterButtonLink variant="secondary" to={`/jobs/new?diskId=${diskId}`}>
              Create sync job
            </RouterButtonLink>
            <RouterButtonLink to={`/disks/${diskId}`}>Open disk</RouterButtonLink>
          </>
        }
      >
        <Alert tone="success" title="Disk added">
          {addition.label} is added with {plural(addition.pools.length, "pool")}.
        </Alert>
      </StepCard>
    );
  }

  const disk = preparation.disk;
  const showError = add.isError && labelError === null;
  return (
    <StepCard
      step="add"
      backOut={backOut}
      actions={
        <Button loading={running} onClick={submit}>
          {addition?.status === "refused" ? "Try again" : "Add disk"}
        </Button>
      }
    >
      <form
        className="flex flex-col gap-4"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Input
          label="Label"
          required
          hint="A name you will recognise, such as Backup D."
          value={label}
          maxLength={60}
          disabled={running}
          onChange={(event) => {
            setLabel(event.target.value);
            setLabelError(null);
            add.reset();
          }}
          {...(labelError === null ? {} : { error: labelError })}
        />
      </form>
      <section
        aria-label="What is added"
        className="flex flex-col gap-2 rounded-card border border-solid border-border bg-surface-sunken p-3"
      >
        <h4 className="m-0 type-label text-fg-1">What is added</h4>
        {disk !== null && (
          <p className="m-0 type-body text-fg-1">
            {diskName(disk)} · {formatSize(disk.sizeBytes)}
          </p>
        )}
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {pools.map((pool) => (
            <li key={String(pool.partition)} className="flex flex-wrap items-baseline gap-2 type-body-sm">
              <span className="font-mono text-fg-1">{pool.name}</span>
              <span className="text-fg-3">
                Single · {placeLabel(pool.partition)} · {formatSize(pool.sizeBytes)}
              </span>
            </li>
          ))}
        </ul>
      </section>
      {running && <Working label="Adding the disk…" lines={[]} />}
      {addition?.status === "refused" && !running && (
        <Alert
          tone={addition.refusal?.code === "failed" || addition.refusal?.code === "helper-unavailable" ? "danger" : "warning"}
          title={refusalTitle(addition)}
        >
          {addition.refusal?.message}
        </Alert>
      )}
      {showError && (
        <Alert tone="danger" title="Couldn't add the disk">
          {errorMessage(add.error)}
        </Alert>
      )}
    </StepCard>
  );
}
