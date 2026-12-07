import { startAdditionRoute, type DiskAddition, type UsbDiskListing } from "@notlost/contracts";
import { Alert, Button, Dialog, EmptyState, Input, RadioGroup, type RadioGroupOption } from "@notlost/design-system";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { sendJsonFor } from "../fetch-json.ts";
import { MISSING_VALUE, PageError } from "../ui/index.ts";
import { additionStepLabels, additionSteps } from "./disk-labels.ts";
import { additionQueryKey, useAdditionQuery, useUsbDisksQuery, usbDisksQueryKey } from "./disk-queries.ts";
import { formatSize } from "./format-bytes.ts";
import { StepList } from "./step-list.tsx";
import { errorCode, errorMessage } from "./use-disk-action.ts";

const LABEL_MISSING = "Enter a label.";

function deviceName(device: UsbDiskListing): string {
  return device.model ?? (`${device.vendor} ${device.product}`.trim() || "USB disk");
}

function deviceOption(device: UsbDiskListing): RadioGroupOption {
  const added = device.addedAs !== null;
  const details = [`Serial ${device.serial === "" ? "none" : device.serial}`, `Port ${device.busId}`, formatSize(device.sizeBytes)].join(
    " · ",
  );
  return {
    value: device.busId,
    label: deviceName(device),
    description: added ? `Added as ${device.addedAs}. ${details}` : details,
    disabled: added,
  };
}

function PickDisk({ onClose, onStarted }: { readonly onClose: () => void; readonly onStarted: (additionId: string) => void }) {
  const devices = useUsbDisksQuery();
  const queryClient = useQueryClient();
  const [busId, setBusId] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [labelError, setLabelError] = useState<string | null>(null);

  const start = useMutation({
    mutationFn: (body: { busId: string; label: string }) => sendJsonFor(startAdditionRoute.response, "POST", startAdditionRoute.path, body),
    onSuccess: ({ additionId }) => {
      void queryClient.invalidateQueries({ queryKey: usbDisksQueryKey });
      onStarted(additionId);
    },
    onError: (error) => {
      const code = errorCode(error);
      if (code === "label-in-use" || code === "label-missing") setLabelError(errorMessage(error));
      // The list was stale: the disk was added meanwhile or is gone. Ask again so its row says so.
      if (code === "already-added" || code === "not-listed") void queryClient.invalidateQueries({ queryKey: usbDisksQueryKey });
    },
  });

  const selected = devices.data?.devices.find((device) => device.busId === busId && device.addedAs === null);

  const submit = () => {
    const trimmed = label.trim();
    if (trimmed === "") {
      setLabelError(LABEL_MISSING);
      return;
    }
    if (selected === undefined) return;
    setLabelError(null);
    start.mutate({ busId: selected.busId, label: trimmed });
  };

  const listed = devices.isSuccess && devices.data.devices.length > 0;
  // Nothing to pick: no USB disk, or only disks already added (still listed, disabled, with their label).
  const empty = devices.isSuccess && devices.data.devices.every((device) => device.addedAs !== null);
  const showError = start.isError && labelError === null;

  return (
    <Dialog
      title="Add disk"
      description="Pick a USB disk the server sees. NotLost wakes it once to read its pool."
      width={560}
      onClose={onClose}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={selected === undefined || empty} loading={start.isPending} onClick={submit}>
            Add disk
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        noValidate
      >
        {devices.isPending && <p className="m-0 type-body text-fg-2">Looking for USB disks…</p>}
        {devices.isError && <PageError title="Couldn't list the USB disks" error={devices.error} onRetry={() => void devices.refetch()} />}
        {empty && (
          <EmptyState
            compact
            icon="hard-drive"
            title="No new disk found"
            description="Plug the disk in and switch it on, then look again."
            action={
              <Button variant="secondary" size="sm" loading={devices.isFetching} onClick={() => void devices.refetch()}>
                Refresh
              </Button>
            }
          />
        )}
        {listed && (
          <RadioGroup
            label="USB disks"
            name="usb-disk"
            options={devices.data.devices.map(deviceOption)}
            value={busId ?? ""}
            onChange={setBusId}
          />
        )}
        {selected !== undefined && selected.serial === "" && (
          <Alert tone="info" title="This disk has no serial number">
            It is recognised by vendor, product and USB port and checked by pool GUID; moving it to another port asks for a confirmation.
          </Alert>
        )}
        {devices.isSuccess && !empty && (
          <Input
            label="Label"
            required
            hint="A name you will recognise, such as Backup A."
            value={label}
            maxLength={60}
            onChange={(event) => {
              setLabel(event.target.value);
              setLabelError(null);
              // The failure belonged to the label that was sent; it would otherwise show as a general alert.
              start.reset();
            }}
            {...(labelError === null ? {} : { error: labelError })}
          />
        )}
        {showError && (
          <Alert tone="danger" title="Couldn't add the disk">
            {errorMessage(start.error)}
          </Alert>
        )}
      </form>
    </Dialog>
  );
}

function refusalTitle(addition: DiskAddition): string {
  switch (addition.refusal?.code) {
    case "no-pool":
      return "No pool found on this disk";
    case "several-pools":
      return "More than one pool on this disk";
    case "already-added":
      return "This disk is already added";
    default:
      return "Couldn't read the disk";
  }
}

function Reading({
  additionId,
  onClose,
  onBack,
}: {
  readonly additionId: string;
  readonly onClose: () => void;
  readonly onBack: () => void;
}) {
  const navigate = useNavigate();
  const addition = useAdditionQuery(additionId);
  const data = addition.data;

  const close = (
    <Button variant="secondary" onClick={onClose}>
      Close
    </Button>
  );

  let body;
  let actions;
  if (addition.isError) {
    body = <PageError title="Couldn't read the disk" error={addition.error} onRetry={() => void addition.refetch()} />;
    actions = close;
  } else if (data === undefined) {
    body = <p className="m-0 type-body text-fg-2">Starting…</p>;
    actions = (
      <Button variant="secondary" onClick={onClose}>
        Cancel
      </Button>
    );
  } else if (data.status === "found" && data.diskId !== null) {
    const diskId = encodeURIComponent(data.diskId);
    body = (
      <Alert tone="success" title="Pool found">
        <span className="block">
          Pool <span className="font-mono">{data.poolName ?? MISSING_VALUE}</span> on {data.label}.
        </span>
        <span className="block">
          GUID <span className="font-mono">{data.poolGuid ?? MISSING_VALUE}</span>
        </span>
      </Alert>
    );
    actions = (
      <>
        <Button variant="secondary" onClick={() => void navigate(`/jobs/new?diskId=${diskId}`)}>
          Create sync job
        </Button>
        <Button onClick={() => void navigate(`/disks/${diskId}`)}>Open disk</Button>
      </>
    );
  } else if (data.status === "refused") {
    const hard = data.refusal?.code === "helper-unavailable" || data.refusal?.code === "failed";
    body = (
      <Alert tone={hard ? "danger" : "warning"} title={refusalTitle(data)}>
        {data.refusal?.message}
      </Alert>
    );
    actions = (
      <>
        {close}
        <Button onClick={onBack}>Back</Button>
      </>
    );
  } else {
    body = (
      <StepList
        label="Reading the disk"
        steps={additionSteps.map((key) => ({ key, label: additionStepLabels[key] }))}
        current={data.step}
      />
    );
    actions = (
      <Button variant="secondary" onClick={onClose}>
        Cancel
      </Button>
    );
  }

  return (
    <Dialog
      title="Add disk"
      description={data === undefined ? undefined : `Reading ${data.label}`}
      width={560}
      onClose={onClose}
      actions={actions}
    >
      {body}
    </Dialog>
  );
}

/** `/disks/new`: pick a USB disk, name it, and watch NotLost read its pool. Closing returns to Disks. */
export function AddDiskDialog() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [additionId, setAdditionId] = useState<string | null>(null);
  const close = () => void navigate("/disks");

  if (additionId === null) return <PickDisk onClose={close} onStarted={setAdditionId} />;
  return (
    <Reading
      additionId={additionId}
      onClose={close}
      onBack={() => {
        queryClient.removeQueries({ queryKey: additionQueryKey(additionId) });
        setAdditionId(null);
      }}
    />
  );
}
