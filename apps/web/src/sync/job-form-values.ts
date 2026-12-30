import {
  createJobBodySchema,
  jobFieldOfPath,
  updateJobBodySchema,
  type CreateJobBody,
  type JobDetail,
  type JobField,
  type Schedule,
  type ScheduleKind,
  type UpdateJobBody,
} from "@notlost/contracts";
import type { z } from "zod";

/** What the job form holds, as typed. */
export interface JobFormValues {
  name: string;
  address: string;
  sourceSubpath: string;
  username: string;
  password: string;
  /** The Pool the job copies to, by its id. */
  poolId: string;
  destinationPath: string;
  mirror: boolean;
  automaticSnapshots: boolean;
  /** One pattern per line. */
  excludes: string;
  enabled: boolean;
  schedule: ScheduleFormValues;
}

/** The Schedule section: what each kind needs is kept while another kind is chosen. */
export interface ScheduleFormValues {
  kind: ScheduleKind | "none";
  /** `HH:MM`, as typed. */
  time: string;
  /** ISO weekdays, 1 is Monday. */
  weekdays: number[];
  day: number;
}

export const DEFAULT_SCHEDULE_FORM: ScheduleFormValues = { kind: "none", time: "02:00", weekdays: [1], day: 1 };

export function scheduleFormOf(schedule: Schedule | null): ScheduleFormValues {
  if (schedule === null) return DEFAULT_SCHEDULE_FORM;
  if (schedule.kind === "daily") return { ...DEFAULT_SCHEDULE_FORM, kind: "daily", time: schedule.time };
  if (schedule.kind === "weekly") return { ...DEFAULT_SCHEDULE_FORM, kind: "weekly", time: schedule.time, weekdays: schedule.weekdays };
  return { ...DEFAULT_SCHEDULE_FORM, kind: "monthly", time: schedule.time, day: schedule.day };
}

/** The schedule to send: null for None, and only the fields its kind has. */
export function scheduleOf(values: ScheduleFormValues) {
  const time = values.time.trim();
  if (values.kind === "none") return null;
  if (values.kind === "daily") return { kind: values.kind, time };
  if (values.kind === "weekly") return { kind: values.kind, time, weekdays: values.weekdays.toSorted((a, b) => a - b) };
  return { kind: values.kind, time, day: values.day };
}

export type JobFieldErrors = Partial<Record<JobField, string>>;

export function emptyJobForm(): JobFormValues {
  return {
    name: "",
    address: "",
    sourceSubpath: "",
    username: "",
    password: "",
    poolId: "",
    destinationPath: "",
    mirror: true,
    automaticSnapshots: true,
    excludes: "",
    enabled: true,
    schedule: DEFAULT_SCHEDULE_FORM,
  };
}

/** The form of a saved job: its password is never sent back, so the field starts empty. */
export function jobFormOf(job: JobDetail): JobFormValues {
  return {
    name: job.name,
    address: job.address,
    sourceSubpath: job.sourceSubpath,
    username: job.username,
    password: "",
    poolId: job.poolId,
    destinationPath: job.destinationPath,
    mirror: job.mirror,
    automaticSnapshots: job.automaticSnapshots,
    excludes: job.excludes.join("\n"),
    enabled: job.enabled,
    schedule: scheduleFormOf(job.schedule),
  };
}

/** A folder without the slashes people type around it: "/photos/2024/" is "photos/2024". */
export function trimSlashes(path: string): string {
  return path.trim().replace(/^\/+|\/+$/g, "");
}

/** One pattern per line; blank lines are dropped. */
export function excludesOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/\r$/, ""))
    .filter((line) => line.trim() !== "");
}

function bodyOf(values: JobFormValues) {
  return {
    name: values.name,
    address: values.address,
    username: values.username,
    password: values.password,
    sourceSubpath: trimSlashes(values.sourceSubpath),
    poolId: values.poolId,
    destinationPath: trimSlashes(values.destinationPath),
    mirror: values.mirror,
    automaticSnapshots: values.automaticSnapshots,
    excludes: excludesOf(values.excludes),
    enabled: values.enabled,
    schedule: scheduleOf(values.schedule),
  };
}

function errorsOf(error: z.ZodError): JobFieldErrors {
  const errors: JobFieldErrors = {};
  for (const issue of error.issues) {
    const field = jobFieldOfPath(issue.path);
    if (field === undefined || errors[field] !== undefined) continue;
    const line = issue.path[1];
    errors[field] = field === "excludes" && typeof line === "number" ? `Line ${line + 1}: ${issue.message}` : issue.message;
  }
  return errors;
}

export type Checked<Body> = { ok: true; body: Body } | { ok: false; errors: JobFieldErrors };

/** The body of Create sync job, checked with the contract's rules, or each field's error. */
export function createBodyOf(values: JobFormValues): Checked<CreateJobBody> {
  const parsed = createJobBodySchema.safeParse(bodyOf(values));
  return parsed.success ? { ok: true, body: parsed.data } : { ok: false, errors: errorsOf(parsed.error) };
}

/** The body of Save changes: every field, and the password only when one was typed (an empty one keeps the saved one). */
export function updateBodyOf(values: JobFormValues): Checked<UpdateJobBody> {
  const { password, ...rest } = bodyOf(values);
  const parsed = updateJobBodySchema.safeParse(password === "" ? rest : { ...rest, password });
  return parsed.success ? { ok: true, body: parsed.data } : { ok: false, errors: errorsOf(parsed.error) };
}
