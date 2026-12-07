import type { JobDetail, JobField } from "@notlost/contracts";
import { Alert, Button, Card, Input, PasswordInput, Select, Switch, Textarea } from "@notlost/design-system";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useDisksQuery } from "../disks/index.ts";
import { jobPath } from "./job-actions.tsx";
import { createBodyOf, emptyJobForm, jobFormOf, updateBodyOf, type JobFieldErrors, type JobFormValues } from "./job-form-values.ts";
import { errorMessage, jobFieldErrors } from "./sync-errors.ts";
import { useCreateJob, useUpdateJob } from "./sync-queries.ts";

export const MIRROR_DESCRIPTION =
  "Deletes files on the disk that are gone from the share. As a guard, a run never deletes when the share couldn't be mounted or is empty: it fails instead.";

function DiskSelect({ value, error, onChange }: { value: string; error: string | undefined; onChange: (diskId: string) => void }) {
  const disks = useDisksQuery();
  const options = (disks.data?.disks ?? []).map((disk) => ({ value: disk.id, label: disk.label }));
  return (
    <Select
      label="Disk"
      required
      placeholder={disks.isPending ? "Loading disks…" : "Choose a disk"}
      options={options}
      value={value}
      onChange={onChange}
      {...(error === undefined ? (disks.isError ? { hint: "Couldn't load the disks." } : {}) : { error })}
    />
  );
}

export interface JobFormProps {
  /** The job to edit; left out to create one. */
  job?: JobDetail;
  /** The disk chosen first on create (`?diskId=`). */
  initialDiskId?: string;
}

/** Create sync job and Edit sync job: the share, where it goes, and the job's options. */
export function JobForm({ job, initialDiskId }: JobFormProps) {
  const navigate = useNavigate();
  const create = useCreateJob();
  const update = useUpdateJob(job?.id ?? "");
  const save = job === undefined ? create : update;
  const [values, setValues] = useState<JobFormValues>(() => (job === undefined ? emptyJobForm(initialDiskId) : jobFormOf(job)));
  const [errors, setErrors] = useState<JobFieldErrors>({});

  const set =
    <Field extends keyof JobFormValues>(field: Field) =>
    (value: JobFormValues[Field]) => {
      setValues((current) => ({ ...current, [field]: value }));
      setErrors(({ [field]: _gone, ...rest }) => rest);
      save.reset();
    };
  const errorOf = (field: JobField) => (errors[field] === undefined ? {} : { error: errors[field] });
  const onSaved = (saved: JobDetail) => void navigate(jobPath(saved.id));
  const onRefused = (error: unknown) => setErrors(jobFieldErrors(error));

  const submit = () => {
    if (job === undefined) {
      const checked = createBodyOf(values);
      if (!checked.ok) return setErrors(checked.errors);
      setErrors({});
      create.mutate(checked.body, { onSuccess: onSaved, onError: onRefused });
    } else {
      const checked = updateBodyOf(values);
      if (!checked.ok) return setErrors(checked.errors);
      setErrors({});
      update.mutate(checked.body, { onSuccess: onSaved, onError: onRefused });
    }
  };

  const otherError = save.isError && Object.keys(errors).length === 0;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      noValidate
    >
      {job?.activeRun != null && (
        <Alert tone="info" title="A run is in progress">
          The run keeps the settings it started with. Changes apply from the next run.
        </Alert>
      )}
      <Card title="Share" subtitle="The SMB share on your NAS that is copied.">
        <div className="flex flex-col gap-4">
          <Input label="Name" required value={values.name} onChange={(event) => set("name")(event.target.value)} {...errorOf("name")} />
          <Input
            label="Share address"
            required
            placeholder="//nas/photos"
            hint="Write it as //host/share."
            value={values.address}
            onChange={(event) => set("address")(event.target.value)}
            {...errorOf("address")}
          />
          <Input
            label="Subfolder"
            hint="A folder in the share to copy; leave it empty for the whole share."
            value={values.sourceSubpath}
            onChange={(event) => set("sourceSubpath")(event.target.value)}
            {...errorOf("sourceSubpath")}
          />
          <Input
            label="User name"
            required
            autoComplete="off"
            value={values.username}
            onChange={(event) => set("username")(event.target.value)}
            {...errorOf("username")}
          />
          <PasswordInput
            label="Password"
            required={job === undefined}
            autoComplete="new-password"
            {...(job === undefined
              ? {}
              : { hint: "Leave it empty to keep the saved password. Changing the address or user name needs it again." })}
            value={values.password}
            onChange={(event) => set("password")(event.target.value)}
            {...errorOf("password")}
          />
        </div>
      </Card>
      <Card title="Destination" subtitle="Where on the disk the copy goes.">
        <div className="flex flex-col gap-4">
          <DiskSelect value={values.diskId} error={errors.diskId} onChange={set("diskId")} />
          <Input
            label="Folder"
            required
            placeholder="photos"
            hint="A folder in the disk's pool. It is created on the first run."
            value={values.destinationPath}
            onChange={(event) => set("destinationPath")(event.target.value)}
            {...errorOf("destinationPath")}
          />
        </div>
      </Card>
      <Card title="Options">
        <div className="flex flex-col gap-4">
          <Switch label="Mirror" description={MIRROR_DESCRIPTION} checked={values.mirror} onChange={set("mirror")} />
          <Textarea
            label="Exclude patterns"
            hint="One pattern per line, such as *.tmp or .DS_Store. Blank lines are ignored."
            rows={4}
            className="font-mono"
            value={values.excludes}
            onChange={(event) => set("excludes")(event.target.value)}
            {...errorOf("excludes")}
          />
          <Switch
            label="Enabled"
            description="A disabled job doesn't run on a schedule."
            checked={values.enabled}
            onChange={set("enabled")}
          />
        </div>
      </Card>
      {otherError && (
        <Alert tone="danger" title="Couldn't save the sync job">
          {errorMessage(save.error)}
        </Alert>
      )}
      <div className="flex gap-2">
        <Button type="submit" loading={save.isPending}>
          {job === undefined ? "Create sync job" : "Save changes"}
        </Button>
        <Button variant="secondary" onClick={() => void navigate(job === undefined ? "/jobs" : jobPath(job.id))}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
