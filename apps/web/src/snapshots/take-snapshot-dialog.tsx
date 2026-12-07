import { Alert, Button, Dialog, Input } from "@notlost/design-system";
import { useState } from "react";
import { errorMessage } from "../disks/index.ts";
import { useTakeSnapshot } from "./snapshot-queries.ts";

export const LABEL_MAX = 200;

export interface TakeSnapshotDialogProps {
  diskId: string;
  diskLabel: string;
  onClose: () => void;
}

/** Take snapshot: a snapshot of the whole pool now, with an optional label. It needs the disk awake. */
export function TakeSnapshotDialog({ diskId, diskLabel, onClose }: TakeSnapshotDialogProps) {
  const [label, setLabel] = useState("");
  const take = useTakeSnapshot(diskId);
  const submit = () => {
    const trimmed = label.trim();
    take.mutate(trimmed === "" ? {} : { label: trimmed }, { onSuccess: onClose });
  };

  return (
    <Dialog
      title="Take snapshot"
      description={`A snapshot of every dataset on ${diskLabel}, as it is now. Retention never removes it.`}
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
        <Input
          label="Label"
          hint="Optional. It shows above the snapshot's name."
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
