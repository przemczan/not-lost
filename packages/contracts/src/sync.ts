import { z } from "zod";
import type { StreamKind } from "./disks.ts";
import { errorBodySchema } from "./error.ts";
import { MAX_EXCLUDE_LENGTH, MAX_RSYNC_EXCLUDES, MAX_SECRET_PLAINTEXT_BYTES } from "./helper/operations.ts";
import { relativePathSchema } from "./helper/names.ts";

// ---------------------------------------------------------------------------------------------------------------
// Field rules (sync 0001). The server validates with these; the web form shows the same messages.
// ---------------------------------------------------------------------------------------------------------------

/** Control characters, including NUL, newline and DEL. */
const CONTROL_CHARACTER = /\p{Cc}/u;

export const MAX_JOB_NAME_LENGTH = 80;
export const MAX_SHARE_ADDRESS_LENGTH = 1024;
export const MAX_SHARE_USERNAME_LENGTH = 256;

export const jobNameSchema = z
  .string()
  .trim()
  .min(1, { message: "Enter a name." })
  .max(MAX_JOB_NAME_LENGTH, { message: `Use at most ${MAX_JOB_NAME_LENGTH} characters.` });

/** The UNC address `//host/share`: a host and one share name, no further parts, no backslashes or control characters. */
export const shareAddressSchema = z
  .string()
  .trim()
  .max(MAX_SHARE_ADDRESS_LENGTH, { message: `Use at most ${MAX_SHARE_ADDRESS_LENGTH} characters.` })
  .regex(/^\/\/[^/\\\s\p{Cc}]+\/[^/\\\p{Cc}]+$/u, { message: "Write the address as //host/share." });

export const shareUsernameSchema = z
  .string()
  .min(1, { message: "Enter the user name." })
  .max(MAX_SHARE_USERNAME_LENGTH, { message: `Use at most ${MAX_SHARE_USERNAME_LENGTH} characters.` })
  .refine((username) => !username.includes("%"), { message: "The user name can't contain %." })
  .refine((username) => !CONTROL_CHARACTER.test(username), { message: "The user name can't contain control characters." });

const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

export const sharePasswordSchema = z
  .string()
  .min(1, { message: "Enter the password." })
  .refine((password) => utf8Length(password) <= MAX_SECRET_PLAINTEXT_BYTES, { message: "Use at most 1 KiB." });

/** The helper's path rules, with a message for the form. */
const formPathSchema = z.string().refine((path) => relativePathSchema.safeParse(path).success, {
  message: "Use a folder path like photos/2024: no empty, . or .. parts, at most 4 KiB.",
});

/** A folder in the share, relative to its root; `""` is the share root. */
export const sourceSubpathSchema = formPathSchema;

/** A folder in the disk's pool, relative to its root dataset, with at least one part. */
export const destinationPathSchema = z.string().min(1, { message: "Enter a folder on the disk." }).pipe(formPathSchema);

export const excludePatternSchema = z
  .string()
  .min(1, { message: "An exclude pattern can't be empty." })
  .max(MAX_EXCLUDE_LENGTH, { message: "Use at most 1 KiB per pattern." })
  .refine((pattern) => !/[\0\n\r]/.test(pattern), { message: "A pattern can't contain NUL or a line break." });

export const excludePatternsSchema = z
  .array(excludePatternSchema)
  .max(MAX_RSYNC_EXCLUDES, { message: `Use at most ${MAX_RSYNC_EXCLUDES} patterns.` });

// ---------------------------------------------------------------------------------------------------------------
// Schedules (sync 0002): structured, in the host's time zone, to the minute.
// ---------------------------------------------------------------------------------------------------------------

/** `HH:MM`, 24-hour, minutes only. */
const TIME_MESSAGE = "Enter a time as HH:MM, such as 02:00.";
export const scheduleTimeSchema = z.string({ message: TIME_MESSAGE }).regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, { message: TIME_MESSAGE });

export const MONTHLY_LAST_DAY = 28;

/** ISO weekday: 1 is Monday, 7 is Sunday. */
const WEEKDAY_MESSAGE = "Choose weekdays from Monday to Sunday.";
export const isoWeekdaySchema = z
  .number({ message: WEEKDAY_MESSAGE })
  .int({ message: WEEKDAY_MESSAGE })
  .min(1, { message: WEEKDAY_MESSAGE })
  .max(7, { message: WEEKDAY_MESSAGE });
export type IsoWeekday = z.infer<typeof isoWeekdaySchema>;

export const scheduleWeekdaysSchema = z
  .array(isoWeekdaySchema, { message: "Choose at least one weekday." })
  .min(1, { message: "Choose at least one weekday." })
  .refine((weekdays) => new Set(weekdays).size === weekdays.length, { message: "Choose each weekday once." });

export const scheduleDaySchema = z
  .number({ message: `Choose a day from 1 to ${MONTHLY_LAST_DAY}.` })
  .int({ message: `Choose a day from 1 to ${MONTHLY_LAST_DAY}.` })
  .min(1, { message: `Choose a day from 1 to ${MONTHLY_LAST_DAY}.` })
  .max(MONTHLY_LAST_DAY, { message: `Choose a day from 1 to ${MONTHLY_LAST_DAY}.` });

export const dailyScheduleSchema = z.strictObject({ kind: z.literal("daily"), time: scheduleTimeSchema });
/** `weekdays` are stored sorted; `normalizeSchedule` sorts them. */
export const weeklyScheduleSchema = z.strictObject({
  kind: z.literal("weekly"),
  weekdays: scheduleWeekdaysSchema,
  time: scheduleTimeSchema,
});
/** Day 1 to 28, so every month has it. */
export const monthlyScheduleSchema = z.strictObject({ kind: z.literal("monthly"), day: scheduleDaySchema, time: scheduleTimeSchema });

export const scheduleSchema = z.discriminatedUnion("kind", [dailyScheduleSchema, weeklyScheduleSchema, monthlyScheduleSchema]);
export type Schedule = z.infer<typeof scheduleSchema>;
export type ScheduleKind = Schedule["kind"];

/** The stored form: weekdays sorted. */
export function normalizeSchedule(schedule: Schedule): Schedule {
  return schedule.kind === "weekly" ? { ...schedule, weekdays: [...schedule.weekdays].toSorted((a, b) => a - b) } : schedule;
}

/** ISO weekdays, Monday first. */
export const weekdayLabels: Record<IsoWeekday, string> = { 1: "Mon", 2: "Tue", 3: "Wed", 4: "Thu", 5: "Fri", 6: "Sat", 7: "Sun" };

/** "Daily at 02:00", "Mon, Thu at 02:00", "Monthly on day 15 at 02:00"; "None" without a schedule. */
export function describeSchedule(schedule: Schedule | null): string {
  if (schedule === null) return "None";
  if (schedule.kind === "daily") return `Daily at ${schedule.time}`;
  if (schedule.kind === "weekly")
    return `${schedule.weekdays.map((day) => weekdayLabels[day] ?? String(day)).join(", ")} at ${schedule.time}`;
  return `Monthly on day ${schedule.day} at ${schedule.time}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------------------------

/** The glossary's six. */
export const runStatusSchema = z.enum(["queued", "running", "succeeded", "failed", "cancelled", "skipped"]);
export type RunStatus = z.infer<typeof runStatusSchema>;

export const activeRunStatuses = ["queued", "running"] as const satisfies readonly RunStatus[];

export const runTriggerSchema = z.enum(["manual", "schedule"]);
export type RunTrigger = z.infer<typeof runTriggerSchema>;

/** Where a run is. `snapshot` and `pruning` happen only when an after-run hook runs them. */
export const runStepSchema = z.enum(["queued", "waking", "mounting", "copying", "snapshot", "pruning", "finishing"]);
export type RunStep = z.infer<typeof runStepSchema>;

export const runStepOutcomeSchema = z.enum(["done", "failed", "cancelled", "warning"]);
export type RunStepOutcome = z.infer<typeof runStepOutcomeSchema>;

export const runStepRecordSchema = z.strictObject({
  step: runStepSchema,
  /** ISO UTC. */
  startedAt: z.iso.datetime(),
  endedAt: z.iso.datetime().nullable(),
  /** Null while the step runs. */
  outcome: runStepOutcomeSchema.nullable(),
});
export type RunStepRecord = z.infer<typeof runStepRecordSchema>;

/** Why a run failed (sync 0005). */
export const runErrorCodes = [
  "wake-failed",
  "locked",
  "share-mount-failed",
  "source-empty",
  "partial-transfer",
  "rsync-failed",
  "interrupted",
  "helper-unavailable",
  "failed",
] as const;
export const runErrorCodeSchema = z.enum(runErrorCodes);
export type RunErrorCode = z.infer<typeof runErrorCodeSchema>;

/** Why a run was recorded as skipped without running (sync 0002, 0003). */
export const runSkipReasonSchema = z.enum(["already-running", "missed"]);
export type RunSkipReason = z.infer<typeof runSkipReasonSchema>;

/** `files-vanished` (rsync exit 24), `unmount-failed`, `after-run-failed` and `after-run-skipped` (sync 0005); after-run hooks add their own codes. */
export const runWarningSchema = z.strictObject({ code: z.string(), message: z.string() });
export type RunWarning = z.infer<typeof runWarningSchema>;

export const runErrorSchema = z.strictObject({ code: runErrorCodeSchema, message: z.string() });
export type RunError = z.infer<typeof runErrorSchema>;

/** The live numbers of a running copy, stored on the run row with its log batch (sync 0006). */
export const runProgressSchema = z.strictObject({
  /** Bytes copied so far, as rsync's progress2 counts them. */
  bytes: z.number().nonnegative(),
  /** 0–100, rsync's own estimate. */
  percent: z.number().min(0).max(100),
  bytesPerSecond: z.number().nonnegative(),
  files: z.number().int().nonnegative(),
  deleted: z.number().int().nonnegative(),
  currentFile: z.string().nullable(),
});
export type RunProgress = z.infer<typeof runProgressSchema>;

export const runSummarySchema = z.strictObject({
  id: z.string(),
  /** Null once the job is deleted; `jobName` keeps its name (sync 0006). */
  jobId: z.string().nullable(),
  jobName: z.string(),
  /** The Pool it copies to (sync 0008); null once the Pool is destroyed, when `poolName` keeps its name (devices 0011). */
  poolId: z.string().nullable(),
  poolName: z.string(),
  /** The labels of the Pool's Disks, joined; for a run, as they were when it was queued. */
  diskLabel: z.string(),
  /** The Pool's Disks now, by id: the Disk pages it shows on; empty once the Pool is destroyed. */
  diskIds: z.array(z.string()),
  trigger: runTriggerSchema,
  dryRun: z.boolean(),
  keepAwake: z.boolean(),
  /** ISO UTC; the schedule time a scheduled run was due. */
  scheduledFor: z.iso.datetime().nullable(),
  status: runStatusSchema,
  /** Null once the run ended. */
  step: runStepSchema.nullable(),
  queuedAt: z.iso.datetime(),
  startedAt: z.iso.datetime().nullable(),
  endedAt: z.iso.datetime().nullable(),
  filesCopied: z.number().int().nullable(),
  bytesCopied: z.number().nullable(),
  filesDeleted: z.number().int().nullable(),
  error: runErrorSchema.nullable(),
  skipReason: runSkipReasonSchema.nullable(),
  warning: runWarningSchema.nullable(),
  /** Set while copying. */
  progress: runProgressSchema.nullable(),
  /** A failed, skipped or warning run not yet marked seen (sync 0005). */
  notice: z.boolean(),
});
export type RunSummary = z.infer<typeof runSummarySchema>;

/** The job's settings as the run used them, copied when it left the queue. */
export const runSettingsSchema = z.strictObject({
  address: z.string(),
  sourceSubpath: z.string(),
  destinationPath: z.string(),
  mirror: z.boolean(),
  automaticSnapshots: z.boolean(),
  excludes: z.array(z.string()),
});
export type RunSettings = z.infer<typeof runSettingsSchema>;

export const runDetailSchema = runSummarySchema.extend({
  /** The steps so far, in order. */
  steps: z.array(runStepRecordSchema),
  /** Every step the run goes through, for the Timeline: Snapshot and Pruning only when the run takes a snapshot. */
  plannedSteps: z.array(runStepSchema),
  /** Null until the run left the queue. */
  settings: runSettingsSchema.nullable(),
  exitCode: z.number().int().nullable(),
  snapshotName: z.string().nullable(),
  /** The full name of the dataset the run's snapshot was taken on, recursive below it (snapshots 0005). */
  snapshotDataset: z.string().nullable(),
  /** The seq of the newest stored log line, 0 before the first. */
  logSeq: z.number().int().nonnegative(),
  /** How many lines the 20,000-line cap dropped. */
  logTrimmed: z.number().int().nonnegative(),
  /** ISO UTC; when retention removed the log lines. */
  logRemovedAt: z.iso.datetime().nullable(),
  seen: z.boolean(),
});
export type RunDetail = z.infer<typeof runDetailSchema>;

export const runLogKindSchema = z.enum(["info", "copied", "deleted", "warning", "error"]);
export type RunLogKind = z.infer<typeof runLogKindSchema>;

export const runLogLineSchema = z.strictObject({
  seq: z.number().int().positive(),
  at: z.iso.datetime(),
  kind: runLogKindSchema,
  text: z.string(),
});
export type RunLogLine = z.infer<typeof runLogLineSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Jobs
// ---------------------------------------------------------------------------------------------------------------

export const jobSummarySchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  address: z.string(),
  username: z.string(),
  sourceSubpath: z.string(),
  /** The Pool it copies to (sync 0008). */
  poolId: z.string(),
  poolName: z.string(),
  /** The labels of the Pool's Disks now, joined. */
  diskLabel: z.string(),
  /** The Pool's Disks now, by id: the Disk pages it shows on. */
  diskIds: z.array(z.string()),
  destinationPath: z.string(),
  mirror: z.boolean(),
  /** Whether a successful run takes a snapshot and prunes (snapshots 0007). */
  automaticSnapshots: z.boolean(),
  excludes: z.array(z.string()),
  enabled: z.boolean(),
  /** Null is None. */
  schedule: scheduleSchema.nullable(),
  /** ISO UTC; null when the job is disabled or has no schedule. */
  nextRunAt: z.iso.datetime().nullable(),
  /** The queued or running run; a job with one is busy and can't be deleted. */
  activeRun: runSummarySchema.nullable(),
  /** The newest run that ended. */
  lastRun: runSummarySchema.nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type JobSummary = z.infer<typeof jobSummarySchema>;

/** Never the password: only whether one is saved. */
export const jobDetailSchema = jobSummarySchema.extend({ passwordSet: z.boolean() });
export type JobDetail = z.infer<typeof jobDetailSchema>;

export const createJobBodySchema = z.strictObject({
  name: jobNameSchema,
  address: shareAddressSchema,
  username: shareUsernameSchema,
  password: sharePasswordSchema,
  sourceSubpath: sourceSubpathSchema,
  poolId: z.string().min(1, { message: "Choose a disk." }),
  destinationPath: destinationPathSchema,
  mirror: z.boolean(),
  automaticSnapshots: z.boolean().default(true),
  excludes: excludePatternsSchema,
  enabled: z.boolean(),
  /** Null, the default, is None. */
  schedule: scheduleSchema.nullable().default(null),
});
/** What a client sends: `schedule` and `automaticSnapshots` may be left out. */
export type CreateJobBody = z.input<typeof createJobBodySchema>;

/** Every field optional. An empty or missing password keeps the saved one; changing the address or user name needs it. */
export const updateJobBodySchema = z.strictObject({
  name: jobNameSchema.optional(),
  address: shareAddressSchema.optional(),
  username: shareUsernameSchema.optional(),
  password: z.union([z.literal(""), sharePasswordSchema]).optional(),
  sourceSubpath: sourceSubpathSchema.optional(),
  poolId: z.string().min(1, { message: "Choose a disk." }).optional(),
  destinationPath: destinationPathSchema.optional(),
  mirror: z.boolean().optional(),
  automaticSnapshots: z.boolean().optional(),
  excludes: excludePatternsSchema.optional(),
  enabled: z.boolean().optional(),
  schedule: scheduleSchema.nullable().optional(),
});
export type UpdateJobBody = z.infer<typeof updateJobBodySchema>;

/** The form's fields; a schedule's own fields are named `schedule.<field>`, and `schedule` holds any other schedule error. */
export const jobFieldSchema = z.enum([
  "name",
  "address",
  "username",
  "password",
  "sourceSubpath",
  "poolId",
  "destinationPath",
  "mirror",
  "automaticSnapshots",
  "excludes",
  "enabled",
  "schedule",
  "schedule.time",
  "schedule.weekdays",
  "schedule.day",
]);
export type JobField = z.infer<typeof jobFieldSchema>;

/** The form field a validation issue's path points at, such as `schedule.time` for `["schedule", "time"]`. */
export function jobFieldOfPath(path: readonly PropertyKey[]): JobField | undefined {
  const [head, next] = path;
  if (head === "schedule") {
    const scheduleField = jobFieldSchema.safeParse(`schedule.${String(next)}`);
    return scheduleField.success ? scheduleField.data : "schedule";
  }
  const field = jobFieldSchema.safeParse(head);
  return field.success ? field.data : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------------------------

/** The `code` of a refusal on the sync routes. */
export const syncErrorCodes = [
  "invalid-request",
  "not-found",
  "name-in-use",
  "destination-overlaps",
  "password-required",
  "job-busy",
  "already-active",
  "finishing",
  "not-cancellable",
  "helper-unavailable",
  "secret-key-unavailable",
] as const;
export const syncErrorCodeSchema = z.enum(syncErrorCodes);
export type SyncErrorCode = z.infer<typeof syncErrorCodeSchema>;

/**
 * `errorBodySchema` plus what a sync refusal may carry: the message per form field for a 400 (and for
 * `name-in-use`, `destination-overlaps` and `password-required`), and the active run for `already-active`.
 */
export const syncErrorBodySchema = errorBodySchema.extend({
  fields: z.partialRecord(jobFieldSchema, z.string()).optional(),
  runId: z.string().optional(),
});
export type SyncErrorBody = z.infer<typeof syncErrorBodySchema>;

// ---------------------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------------------

export const jobIdParamsSchema = z.strictObject({ jobId: z.string().min(1) });
export const runIdParamsSchema = z.strictObject({ runId: z.string().min(1) });

/** One Pool, or with `diskId` every Pool on that Disk (sync 0008). */
const poolScopeQuery = { poolId: z.string().min(1).optional(), diskId: z.string().min(1).optional() };

export const listJobsQuerySchema = z.strictObject(poolScopeQuery);

/** `GET /api/jobs?poolId=&diskId=` */
export const listJobsRoute = {
  method: "GET",
  path: "/api/jobs",
  query: listJobsQuerySchema,
  response: z.strictObject({ jobs: z.array(jobSummarySchema) }),
} as const;

/** `GET /api/jobs/:jobId`; 404 `not-found`. */
export const getJobRoute = { method: "GET", path: "/api/jobs/:jobId", response: jobDetailSchema } as const;

/** `POST /api/jobs`: 201; 400 with `fields`; 409 `name-in-use` or `destination-overlaps`; 503. */
export const createJobRoute = { method: "POST", path: "/api/jobs", body: createJobBodySchema, response: jobDetailSchema } as const;

/** `PATCH /api/jobs/:jobId`, also Enable and Disable; 400 `password-required`; 404; 409; 503. Applies from the next run. */
export const updateJobRoute = {
  method: "PATCH",
  path: "/api/jobs/:jobId",
  body: updateJobBodySchema,
  response: jobDetailSchema,
} as const;

/** `DELETE /api/jobs/:jobId`: 204; 404; 409 `job-busy`. */
export const deleteJobRoute = { method: "DELETE", path: "/api/jobs/:jobId" } as const;

export const startRunBodySchema = z.strictObject({
  dryRun: z.boolean(),
  keepAwake: z.boolean(),
});
export type StartRunBody = z.infer<typeof startRunBodySchema>;

/** `POST /api/jobs/:jobId/runs`: 202 `{ runId }`; 404; 409 `already-active` with the active `runId`. */
export const startRunRoute = {
  method: "POST",
  path: "/api/jobs/:jobId/runs",
  body: startRunBodySchema,
  response: z.strictObject({ runId: z.string() }),
} as const;

/** `notices` lists the unseen notices (sync 0005), for the Overview; Run history's tags are the others. */
export const runFilterSchema = z.enum(["all", "active", "failed", "skipped", "dry-run", "notices"]);
export type RunFilter = z.infer<typeof runFilterSchema>;

export const RUNS_PAGE_SIZE = 50;

export const listRunsQuerySchema = z.strictObject({
  filter: runFilterSchema.default("all"),
  jobId: z.string().min(1).optional(),
  ...poolScopeQuery,
  /** From 1. */
  page: z.coerce.number().int().min(1).default(1),
});
export type ListRunsQuery = z.infer<typeof listRunsQuerySchema>;

export const runCountsSchema = z.strictObject({
  all: z.number().int().nonnegative(),
  active: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  "dry-run": z.number().int().nonnegative(),
  /** The same number as the sidebar's notice count, within `jobId`, `poolId` and `diskId`. */
  notices: z.number().int().nonnegative(),
});
export type RunCounts = z.infer<typeof runCountsSchema>;

export const runPageSchema = z.strictObject({
  runs: z.array(runSummarySchema),
  page: z.number().int().min(1),
  pageCount: z.number().int().min(1),
  /** Per filter tag, within `jobId`, `poolId` and `diskId`. */
  counts: runCountsSchema,
});
export type RunPage = z.infer<typeof runPageSchema>;

/** `GET /api/runs?filter=&jobId=&poolId=&diskId=&page=`: newest queued first, 50 a page. */
export const listRunsRoute = { method: "GET", path: "/api/runs", query: listRunsQuerySchema, response: runPageSchema } as const;

/** `GET /api/runs/:runId`; 404. */
export const getRunRoute = { method: "GET", path: "/api/runs/:runId", response: runDetailSchema } as const;

export const RUN_LOG_PAGE_MAX = 1000;

const booleanQuery = z.enum(["true", "false"]).transform((value) => value === "true");

export const runLogQuerySchema = z.strictObject({
  /** Lines after this seq, oldest first. */
  after: z.coerce.number().int().nonnegative().optional(),
  /** Lines before this seq: the newest `limit` of them, oldest first. Paging to older lines. */
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(RUN_LOG_PAGE_MAX).default(RUN_LOG_PAGE_MAX),
  errorsOnly: booleanQuery.default(false),
});
export type RunLogQuery = z.infer<typeof runLogQuerySchema>;

export const runLogPageSchema = z.strictObject({
  lines: z.array(runLogLineSchema),
  /** Whether stored lines older than the first one returned exist (within `errorsOnly`). */
  hasOlder: z.boolean(),
  logSeq: z.number().int().nonnegative(),
  logTrimmed: z.number().int().nonnegative(),
  logRemovedAt: z.iso.datetime().nullable(),
});
export type RunLogPage = z.infer<typeof runLogPageSchema>;

/**
 * `GET /api/runs/:runId/log?after=&before=&limit=&errorsOnly=`; 404. Without `after` or `before`, the newest
 * `limit` lines.
 */
export const runLogRoute = { method: "GET", path: "/api/runs/:runId/log", query: runLogQuerySchema, response: runLogPageSchema } as const;

/** `POST /api/runs/:runId/cancel`: 202; 404; 409 `finishing` or `not-cancellable`. */
export const cancelRunRoute = { method: "POST", path: "/api/runs/:runId/cancel" } as const;

/** `POST /api/runs/:runId/seen`: 204; 404. */
export const markRunSeenRoute = { method: "POST", path: "/api/runs/:runId/seen" } as const;

export const markRunsSeenBodySchema = z.union([
  z.strictObject({ runIds: z.array(z.string().min(1)).min(1).max(500) }),
  z.strictObject({ all: z.literal(true) }),
]);
export type MarkRunsSeenBody = z.infer<typeof markRunsSeenBodySchema>;

/** `POST /api/runs/seen`: 204. "Mark all seen" sends `{ all: true }`. */
export const markRunsSeenRoute = { method: "POST", path: "/api/runs/seen", body: markRunsSeenBodySchema } as const;

/** The queues of a Disk's Pools together (devices 0007). */
export const diskQueueSchema = z.strictObject({
  /** The first running run of its Pools. */
  running: runSummarySchema.nullable(),
  /** In the order they run. */
  queued: z.array(runSummarySchema),
});
export type DiskQueue = z.infer<typeof diskQueueSchema>;

/** `GET /api/disks/:diskId/queue`; 404. */
export const diskQueueRoute = { method: "GET", path: "/api/disks/:diskId/queue", response: diskQueueSchema } as const;

/** The next scheduled run of one enabled job. */
export const upcomingRunSchema = z.strictObject({
  jobId: z.string(),
  jobName: z.string(),
  poolId: z.string(),
  /** The Pool's Disks, by id. */
  diskIds: z.array(z.string()),
  /** ISO UTC. */
  at: z.iso.datetime(),
});
export type UpcomingRun = z.infer<typeof upcomingRunSchema>;

export const UPCOMING_RUNS_DEFAULT_LIMIT = 10;
export const UPCOMING_RUNS_MAX_LIMIT = 100;

export const upcomingRunsQuerySchema = z.strictObject({
  ...poolScopeQuery,
  limit: z.coerce.number().int().min(1).max(UPCOMING_RUNS_MAX_LIMIT).default(UPCOMING_RUNS_DEFAULT_LIMIT),
});
export type UpcomingRunsQuery = z.infer<typeof upcomingRunsQuerySchema>;

export const upcomingRunsSchema = z.strictObject({
  /** The host's IANA time zone, which schedules use. */
  timeZone: z.string(),
  /** One per enabled job with a schedule, soonest first. */
  runs: z.array(upcomingRunSchema),
});
export type UpcomingRuns = z.infer<typeof upcomingRunsSchema>;

/** `GET /api/schedules/upcoming?poolId=&diskId=&limit=`: each enabled job's next scheduled run, soonest first. */
export const upcomingRunsRoute = {
  method: "GET",
  path: "/api/schedules/upcoming",
  query: upcomingRunsQuerySchema,
  response: upcomingRunsSchema,
} as const;

/** The longest window the schedule timeline answers for; the Week view asks for 7 days. */
export const SCHEDULE_TIMELINE_MAX_WINDOW_MS = 8 * 24 * 60 * 60 * 1000;

export const scheduleTimelineQuerySchema = z
  .strictObject({
    /** ISO UTC, inclusive. */
    from: z.iso.datetime({ message: "Enter the window's start as an ISO date and time." }),
    /** ISO UTC, exclusive. */
    to: z.iso.datetime({ message: "Enter the window's end as an ISO date and time." }),
    ...poolScopeQuery,
  })
  .superRefine(({ from, to }, context) => {
    const length = Date.parse(to) - Date.parse(from);
    if (length <= 0) context.addIssue({ code: "custom", path: ["to"], message: "The window must end after it starts." });
    else if (length > SCHEDULE_TIMELINE_MAX_WINDOW_MS)
      context.addIssue({ code: "custom", path: ["to"], message: "The window can be at most 8 days long." });
  });
export type ScheduleTimelineQuery = z.infer<typeof scheduleTimelineQuerySchema>;

/** One occurrence of an enabled job's schedule inside the window. */
export const scheduledRunSchema = z.strictObject({
  jobId: z.string(),
  jobName: z.string(),
  poolId: z.string(),
  /** The Pool's Disks, by id. */
  diskIds: z.array(z.string()),
  /** ISO UTC. */
  at: z.iso.datetime(),
  /** How long the job's last finished run took; null when it never finished a run. */
  expectedDurationMs: z.number().int().nonnegative().nullable(),
});
export type ScheduledRun = z.infer<typeof scheduledRunSchema>;

/** A run that started or ended inside the window, or is still running across it. Queued runs are left out. */
export const timelineRunSchema = z.strictObject({
  id: z.string(),
  /** Null once the job is deleted. */
  jobId: z.string().nullable(),
  jobName: z.string(),
  /** Null once the Pool is destroyed (devices 0011). */
  poolId: z.string().nullable(),
  /** The Pool's Disks, by id; empty once the Pool is destroyed. */
  diskIds: z.array(z.string()),
  status: runStatusSchema,
  /** ISO UTC; null for a run that ended without starting (skipped). */
  startedAt: z.iso.datetime().nullable(),
  /** ISO UTC; null while running. */
  endedAt: z.iso.datetime().nullable(),
  warning: runWarningSchema.nullable(),
});
export type TimelineRun = z.infer<typeof timelineRunSchema>;

export const scheduleTimelineSchema = z.strictObject({
  /** The host's IANA time zone, which schedules use. */
  timeZone: z.string(),
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  /** Every occurrence inside the window, soonest first. */
  scheduled: z.array(scheduledRunSchema),
  /** Oldest start first. */
  runs: z.array(timelineRunSchema),
});
export type ScheduleTimeline = z.infer<typeof scheduleTimelineSchema>;

/**
 * `GET /api/schedules/timeline?from=&to=&poolId=&diskId=`: every occurrence of every enabled, scheduled job in the window
 * and the runs that overlap it; 400 for a window that is empty, reversed or longer than 8 days.
 */
export const scheduleTimelineRoute = {
  method: "GET",
  path: "/api/schedules/timeline",
  query: scheduleTimelineQuerySchema,
  response: scheduleTimelineSchema,
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Streams (platform 0011)
// ---------------------------------------------------------------------------------------------------------------

export const RUN_EVENTS_HEARTBEAT_MS = 25_000;

export const runLogEventSchema = z.strictObject({ type: z.literal("run.log"), line: runLogLineSchema });
export const runProgressEventSchema = z.strictObject({
  type: z.literal("run.progress"),
  runId: z.string(),
  progress: runProgressSchema,
});
export const runStateEventSchema = z.strictObject({ type: z.literal("run.state"), run: runDetailSchema });
export const runEndEventSchema = z.strictObject({ type: z.literal("run.end"), runId: z.string(), status: runStatusSchema });

export const runEventSchema = z.discriminatedUnion("type", [
  runLogEventSchema,
  runProgressEventSchema,
  runStateEventSchema,
  runEndEventSchema,
]);
export type RunEvent = z.infer<typeof runEventSchema>;

/**
 * `GET /api/runs/:runId/events?after=`: a progress stream. `run.log` has the line's seq as its id; `run.progress`,
 * `run.state` and `run.end` have the run's current `logSeq`. It replays the stored lines after `Last-Event-ID` (or
 * `?after=`), sends `run.state`, then continues live. For a run that ended it sends `run.state` and `run.end`, then
 * closes. The SSE `event:` is the event's `type`, `data:` its JSON; a heartbeat comment goes out every 25 s.
 */
export const runEventsRoute = {
  method: "GET",
  path: "/api/runs/:runId/events",
  query: z.strictObject({ after: z.coerce.number().int().nonnegative().optional() }),
  stream: "progress" satisfies StreamKind,
  events: runEventSchema,
} as const;

export const runsStateEventSchema = z.strictObject({ type: z.literal("run.state"), run: runSummarySchema });
export const runsEndedEventSchema = z.strictObject({ type: z.literal("run.ended"), run: runSummarySchema });

export const runsEventSchema = z.discriminatedUnion("type", [runsStateEventSchema, runsEndedEventSchema]);
export type RunsEvent = z.infer<typeof runsEventSchema>;

/**
 * `GET /api/runs/events`: a full-state stream. On connect one `run.state` per queued or running run, then
 * `run.state` on each change (progress at most once a second) and `run.ended` when a run ends. No ids.
 */
export const runsEventsRoute = {
  method: "GET",
  path: "/api/runs/events",
  stream: "full-state" satisfies StreamKind,
  events: runsEventSchema,
} as const;
