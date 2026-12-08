import type { DiskDetail, UpdateDiskBody } from "@notlost/contracts";
import { Alert, Button, Card, DescriptionList, Input, Switch } from "@notlost/design-system";
import { useState } from "react";
import { RetentionSummary } from "../snapshots/index.ts";
import { MISSING_VALUE } from "../ui/index.ts";
import { useDisk } from "./disk-layout.tsx";
import { diskPoolId, diskUrl } from "./disk-queries.ts";
import { errorCode, errorMessage, useDiskWrite } from "./use-disk-action.ts";

const LABEL_MISSING = "Enter a label.";

function SettingsForm({ disk }: { readonly disk: DiskDetail }) {
  const [label, setLabel] = useState(disk.label);
  const [sleepWhenIdle, setSleepWhenIdle] = useState(disk.sleepWhenIdle);
  const [spinDownOnSleep, setSpinDownOnSleep] = useState(disk.spinDownOnSleep);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = useDiskWrite((body: Required<UpdateDiskBody>) => ({ method: "PATCH", url: diskUrl(disk.id), body }));

  const submit = () => {
    const trimmed = label.trim();
    setSaved(false);
    if (trimmed === "") {
      setLabelError(LABEL_MISSING);
      return;
    }
    setLabelError(null);
    save.mutate(
      { label: trimmed, sleepWhenIdle, spinDownOnSleep },
      {
        onSuccess: () => {
          setLabel(trimmed);
          setSaved(true);
        },
        onError: (error) => {
          const code = errorCode(error);
          if (code === "label-in-use" || code === "label-missing") setLabelError(errorMessage(error));
        },
      },
    );
  };

  const otherError = save.isError && labelError === null;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      noValidate
    >
      <Input
        label="Label"
        required
        value={label}
        maxLength={60}
        onChange={(event) => {
          setLabel(event.target.value);
          setLabelError(null);
          setSaved(false);
          // The failure belonged to the label that was sent; it would otherwise show as a general alert.
          save.reset();
        }}
        {...(labelError === null ? {} : { error: labelError })}
      />
      <Switch
        label="Sleep when the queue is empty"
        description="The disk powers down once nothing is queued, running or being browsed."
        checked={sleepWhenIdle}
        onChange={(checked) => {
          setSleepWhenIdle(checked);
          setSaved(false);
        }}
      />
      <Switch
        label="Spin the disk down when it sleeps"
        description="Stops the platters before the disk is powered down. Turn off for a disk that doesn't accept the standby command."
        checked={spinDownOnSleep}
        onChange={(checked) => {
          setSpinDownOnSleep(checked);
          setSaved(false);
        }}
      />
      {otherError && (
        <Alert tone="danger" title="Couldn't save the changes">
          {errorMessage(save.error)}
        </Alert>
      )}
      {saved && (
        <Alert tone="success" title="Saved">
          The changes are saved.
        </Alert>
      )}
      <div>
        <Button type="submit" loading={save.isPending}>
          Save changes
        </Button>
      </div>
    </form>
  );
}

/** `/disks/:diskId/settings`: the disk's label and sleep settings, and the identity NotLost recognises it by. */
export function DiskSettingsPage() {
  const disk = useDisk();
  return (
    <div className="flex flex-col gap-4">
      <Card title="Settings">
        <SettingsForm disk={disk} />
      </Card>
      <Card title="Identity" subtitle="How NotLost recognises this disk. These can't be changed.">
        <DescriptionList
          items={[
            { label: "Fingerprint", value: disk.fingerprint, mono: true },
            { label: "USB port", value: disk.usbPort, mono: true },
            { label: "Pool", value: disk.poolName ?? MISSING_VALUE, mono: true },
            { label: "GUID", value: disk.poolGuid ?? MISSING_VALUE, mono: true },
            { label: "Retention", value: <RetentionSummary diskId={disk.id} poolId={diskPoolId(disk)} /> },
          ]}
        />
      </Card>
    </div>
  );
}
