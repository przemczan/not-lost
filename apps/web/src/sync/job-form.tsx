import { MONTHLY_LAST_DAY, type DiskSummary, type IsoWeekday, type JobDetail, type JobField, type PoolSummary } from "@notlost/contracts";
import {
  Alert,
  Button,
  Card,
  Input,
  PasswordInput,
  SegmentedControl,
  Select,
  SelectMenu,
  Switch,
  Tag,
  Textarea,
} from "@notlost/design-system";
import { useId, useState } from "react";
import { useNavigate } from "react-router";
import { onlyPoolOf, partitionLabel, useDisksQuery } from "../disks/index.ts";
import { poolStateBadge } from "../pools/index.ts";
import { hostTimeZone } from "../ui/index.ts";
import { jobPath } from "./job-actions.tsx";
import {
  createBodyOf,
  emptyJobForm,
  jobFormOf,
  updateBodyOf,
  type JobFieldErrors,
  type JobFormValues,
  type ScheduleFormValues,
} from "./job-form-values.ts";
import { errorMessage, jobFieldErrors } from "./sync-errors.ts";
import { weekdayLabels } from "./sync-labels.ts";
import { useCreateJob, useUpdateJob } from "./sync-queries.ts";

export const MIRROR_DESCRIPTION =
  "Deletes files on the disk that are gone from the share. As a guard, a run never deletes when the share couldn't be mounted or is empty: it fails instead.";

const AUTOMATIC_SNAPSHOTS_DESCRIPTION =
  "Takes a snapshot of the destination's dataset after each successful run. Turn it off for data that changes a lot, as old versions take up space. Snapshots already taken stay until you remove them, and other jobs copying into the same dataset can still take their own.";

/** "on Backup A · Whole disk", with the Pool's problem when it has one; a Mirror's Disks are joined. */
function poolOptionLine(pool: PoolSummary): string {
  const disks = pool.members.map((member) => member.diskLabel ?? member.diskId).filter((label) => label !== null);
  const places = [...new Set(pool.members.map(partitionLabel).filter((place) => place !== null))];
  const parts = [
    disks.length === 0 ? null : `on ${disks.join(", ")}`,
    ...places,
    pool.problem === null ? null : poolStateBadge(pool).label,
  ];
  return parts.filter((part) => part !== null).join(" · ");
}

/** Every Pool NotLost knows, once, though the Disks list them each; a Mirror is on two Disks. */
function knownPools(disks: readonly DiskSummary[]): PoolSummary[] {
  const pools = new Map<string, PoolSummary>();
  for (const pool of disks.flatMap((disk) => disk.pools)) if (!pools.has(pool.id)) pools.set(pool.id, pool);
  return [...pools.values()];
}

/** Lists each Pool by its name, with its Disks and its place on them under it; the value is the Pool's id. */
function PoolSelect({ value, error, onChange }: { value: string; error: string | undefined; onChange: (poolId: string) => void }) {
  const disks = useDisksQuery();
  const options = knownPools(disks.data?.disks ?? []).map((pool) => ({
    value: pool.id,
    label: pool.name,
    description: poolOptionLine(pool),
  }));
  return (
    <SelectMenu
      label="Pool"
      required
      placeholder={disks.isPending ? "Loading pools…" : "Choose a pool"}
      options={options}
      value={value}
      onChange={onChange}
      {...(error === undefined ? (disks.isError ? { hint: "Couldn't load the pools." } : {}) : { error })}
    />
  );
}

const scheduleKinds = [
  { value: "none", label: "None" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
] as const satisfies readonly { value: ScheduleFormValues["kind"]; label: string }[];

const isoWeekdays: IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];

/** Two short fields side by side on wide screens, one column on narrow ones. */
const fieldPairClasses = "grid items-start gap-4 sm:grid-cols-2";

const monthDays = Array.from({ length: MONTHLY_LAST_DAY }, (_, index) => String(index + 1));

function FieldMessage({ id, error }: { readonly id: string; readonly error: string | undefined }) {
  if (error === undefined) return null;
  return (
    <p id={id} className="m-0 type-caption text-danger-fg">
      {error}
    </p>
  );
}

function ScheduleFields({
  value,
  errors,
  onChange,
}: {
  readonly value: ScheduleFormValues;
  readonly errors: JobFieldErrors;
  readonly onChange: (value: ScheduleFormValues) => void;
}) {
  const id = useId();
  const change = (patch: Partial<ScheduleFormValues>) => onChange({ ...value, ...patch });
  const toggleWeekday = (day: IsoWeekday) =>
    change({ weekdays: value.weekdays.includes(day) ? value.weekdays.filter((item) => item !== day) : [...value.weekdays, day] });
  const dayError = errors["schedule.day"];
  const timeError = errors["schedule.time"];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <span id={`${id}-repeats`} className="type-label text-fg-1">
          Repeats
        </span>
        <SegmentedControl
          aria-labelledby={`${id}-repeats`}
          {...(errors.schedule === undefined ? {} : { "aria-describedby": `${id}-schedule-error` })}
          options={[...scheduleKinds]}
          value={value.kind}
          onChange={(kind) => {
            const chosen = scheduleKinds.find((item) => item.value === kind);
            if (chosen !== undefined) change({ kind: chosen.value });
          }}
        />
        <FieldMessage id={`${id}-schedule-error`} error={errors.schedule} />
      </div>
      {value.kind === "weekly" && (
        <fieldset
          className="m-0 flex flex-col gap-1.5 border-0 p-0"
          {...(errors["schedule.weekdays"] === undefined ? {} : { "aria-describedby": `${id}-weekdays-error` })}
        >
          <legend className="mb-1.5 p-0 type-label text-fg-1">Weekdays</legend>
          <div className="flex flex-wrap gap-2">
            {isoWeekdays.map((day) => (
              <Tag key={day} selected={value.weekdays.includes(day)} onClick={() => toggleWeekday(day)}>
                {weekdayLabels[day]}
              </Tag>
            ))}
          </div>
          <FieldMessage id={`${id}-weekdays-error`} error={errors["schedule.weekdays"]} />
        </fieldset>
      )}
      {value.kind !== "none" && (
        <>
          <div className={fieldPairClasses}>
            {value.kind === "monthly" && (
              <Select
                label="Day of the month"
                required
                options={monthDays}
                value={String(value.day)}
                onChange={(day) => change({ day: Number(day) })}
                {...(dayError === undefined ? { hint: `1 to ${MONTHLY_LAST_DAY}, so every month has it.` } : { error: dayError })}
              />
            )}
            <Input
              label="Time"
              required
              placeholder="02:00"
              autoComplete="off"
              value={value.time}
              onChange={(event) => change({ time: event.target.value })}
              {...(timeError === undefined ? { hint: "24-hour, as HH:MM." } : { error: timeError })}
            />
          </div>
          <p className="m-0 type-caption text-fg-3">Times are in the host's time zone ({hostTimeZone()}).</p>
        </>
      )}
    </div>
  );
}

export interface JobFormProps {
  /** The job to edit; left out to create one. */
  job?: JobDetail;
  /** The Disk whose Pool is chosen first on create (`?diskId=`), when it holds one Pool only. */
  initialDiskId?: string;
  /** The Pool chosen first on create (`?poolId=`); it wins over `initialDiskId`. */
  initialPoolId?: string;
}

/** Create sync job and Edit sync job: the share, where it goes, and the job's options. */
export function JobForm({ job, initialDiskId, initialPoolId }: JobFormProps) {
  const navigate = useNavigate();
  const create = useCreateJob();
  const update = useUpdateJob(job?.id ?? "");
  const save = job === undefined ? create : update;
  const [values, setValues] = useState<JobFormValues>(() => (job === undefined ? emptyJobForm() : jobFormOf(job)));
  const [errors, setErrors] = useState<JobFieldErrors>({});
  // The Pool chosen first (`?poolId=`), or the one Pool of the Disk chosen first (`?diskId=`), once the Disks are known.
  const disks = useDisksQuery();
  const [pending, setPending] = useState(job === undefined && (initialPoolId !== undefined || initialDiskId !== undefined));
  if (pending && disks.data !== undefined) {
    setPending(false);
    const known = disks.data.disks.some((disk) => disk.pools.some((pool) => pool.id === initialPoolId));
    const disk = disks.data.disks.find((item) => item.id === initialDiskId);
    const poolId = known ? initialPoolId : disk === undefined ? undefined : onlyPoolOf(disk)?.id;
    if (poolId !== undefined) setValues((current) => (current.poolId === "" ? { ...current, poolId } : current));
  }

  const set =
    <Field extends keyof JobFormValues>(field: Field) =>
    (value: JobFormValues[Field]) => {
      setValues((current) => ({ ...current, [field]: value }));
      // A schedule's own fields are named `schedule.<field>`: changing it clears them too.
      setErrors((current) => Object.fromEntries(Object.entries(current).filter(([key]) => key !== field && !key.startsWith(`${field}.`))));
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
          <div className={fieldPairClasses}>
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
          </div>
          <Input
            label="Subfolder"
            hint="A folder in the share to copy; leave it empty for the whole share."
            value={values.sourceSubpath}
            onChange={(event) => set("sourceSubpath")(event.target.value)}
            {...errorOf("sourceSubpath")}
          />
          <div className={fieldPairClasses}>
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
        </div>
      </Card>
      <Card title="Destination" subtitle="The pool the copy goes to, and the folder in it.">
        <div className={fieldPairClasses}>
          <PoolSelect value={values.poolId} error={errors.poolId} onChange={set("poolId")} />
          <Input
            label="Folder"
            required
            placeholder="photos"
            hint="A folder in the pool, from its root. It is created on the first run."
            value={values.destinationPath}
            onChange={(event) => set("destinationPath")(event.target.value)}
            {...errorOf("destinationPath")}
          />
        </div>
      </Card>
      <Card title="Schedule" subtitle="When the job runs by itself. Run now still starts it by hand.">
        <ScheduleFields value={values.schedule} errors={errors} onChange={set("schedule")} />
      </Card>
      <Card title="Options">
        <div className="flex flex-col gap-4">
          <Switch label="Mirror" description={MIRROR_DESCRIPTION} checked={values.mirror} onChange={set("mirror")} />
          <Switch
            label="Automatic snapshots"
            description={AUTOMATIC_SNAPSHOTS_DESCRIPTION}
            checked={values.automaticSnapshots}
            onChange={set("automaticSnapshots")}
          />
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
