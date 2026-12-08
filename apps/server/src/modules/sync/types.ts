import type {
  CreateJobBody,
  DiskQueue,
  JobDetail,
  JobField,
  JobSummary,
  ListRunsQuery,
  MarkRunsSeenBody,
  RunDetail,
  RunLogKind,
  RunLogPage,
  RunLogQuery,
  RunPage,
  RunProgress,
  RunSkipReason,
  RunSummary,
  RunTrigger,
  RunWarning,
  SyncErrorCode,
  UpdateJobBody,
} from "@notlost/contracts";
import type { PoolScope } from "@notlost/core";

/** A refusal of a sync call. Routes answer it as its status and `{code, message, fields?, runId?}`. */
export class SyncError extends Error {
  override name = "SyncError";
  readonly code: SyncErrorCode;
  /** Per form field, for `invalid-request`, `name-in-use`, `destination-overlaps` and `password-required`. */
  readonly fields: Partial<Record<JobField, string>> | undefined;
  /** The active run, for `already-active`. */
  readonly runId: string | undefined;

  constructor(
    code: SyncErrorCode,
    message: string,
    details?: { readonly fields?: Partial<Record<JobField, string>>; readonly runId?: string },
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.code = code;
    this.fields = details?.fields;
    this.runId = details?.runId;
  }
}

/** Encrypts a share password; by default the helper's `secrets.encrypt`, bound to the share id, address and user name. */
export type EncryptPassword = (input: {
  readonly shareId: string;
  readonly address: string;
  readonly username: string;
  readonly plaintext: string;
}) => Promise<string>;

export interface JobService {
  /** One Pool's jobs, or with `diskId` those of every Pool on that Disk (sync 0008). */
  list(filter?: PoolScope): JobSummary[];
  get(jobId: string): JobDetail | null;
  /** Throws `SyncError` `invalid-request`, `name-in-use`, `destination-overlaps`, `helper-unavailable`, `secret-key-unavailable`. */
  create(input: CreateJobBody): Promise<JobDetail>;
  /** Applies from the next run. Also throws `not-found` and `password-required`. */
  update(jobId: string, patch: UpdateJobBody): Promise<JobDetail>;
  /** Throws `not-found` and `job-busy`; writes the `sync-job-delete` audit entry. */
  delete(jobId: string): Promise<void>;
  /** Called after each create, edit and delete; the scheduler listens. Returns the unsubscribe. */
  onChange(listener: () => void): () => void;
}

export interface StartRunOptions {
  readonly trigger: RunTrigger;
  readonly dryRun?: boolean;
  readonly keepAwake?: boolean;
  /** ISO UTC; the schedule time, for a scheduled start. */
  readonly scheduledFor?: string;
}

/** Published after a run's final row is written, once per run (sync 0005). */
export interface RunEnded {
  readonly run: RunDetail;
}

/** The Pool the run copied to, as it was imported for the run. */
export interface AfterRunPool {
  readonly poolId: string;
  readonly poolName: string;
  readonly poolGuid: string;
}

export interface AfterRunContext {
  readonly run: RunDetail;
  /** Null when the job was deleted meanwhile. */
  readonly job: JobDetail | null;
  readonly pool: AfterRunPool;
  /** Aborted by Cancel and by shutdown. */
  readonly signal: AbortSignal;
  /** Records the step on the run's Timeline and log. */
  step(name: "snapshot" | "pruning"): void;
  log(kind: RunLogKind, text: string): void;
}

/** What an after-run hook may report. A warning (or a throw) sets the run's warning and never fails it. */
export interface AfterRunOutcome {
  readonly warning?: RunWarning;
  /** The snapshot taken: `name` on the full dataset name `dataset`, recursive below it (snapshots 0005). */
  readonly snapshot?: { readonly dataset: string; readonly name: string };
}

/** Runs after a succeeded run that isn't a dry run, inside the run lease (sync 0003). Internal: never on a route. */
export type AfterRunHook = (context: AfterRunContext) => Promise<AfterRunOutcome | void>;

export interface RunService {
  /** A manual start of a busy job throws `SyncError("already-active", {runId})`; a scheduled one is written as `skipped`. */
  start(jobId: string, options: StartRunOptions): Promise<{ readonly run: RunSummary; readonly skipped: boolean }>;
  recordSkipped(jobId: string, options: { readonly reason: RunSkipReason; readonly scheduledFor: string }): RunSummary;
  /** Throws `not-found`, `finishing` and `not-cancellable`. */
  cancel(runId: string): Promise<void>;
  get(runId: string): RunDetail | null;
  list(query: ListRunsQuery): RunPage;
  /** Throws `not-found`. */
  log(runId: string, query: RunLogQuery): RunLogPage;
  /** The queues of every Pool on the Disk together: the first running run, then the queued ones in queued order. */
  queue(diskId: string): DiskQueue;
  lastForJob(jobId: string): RunSummary | null;
  /** The last ended run of one Pool, or of any Pool on one Disk. */
  lastIn(scope: PoolScope): RunSummary | null;
  markSeen(selection: MarkRunsSeenBody): void;
  /** Every change of an active run's row, progress at most once a second, and the ended row. Returns the unsubscribe. */
  onRunChange(listener: (run: RunSummary) => void): () => void;
  onRunEnded(listener: (event: RunEnded) => void): () => void;
  /** A run's stored log lines as they are committed, and its progress, for the progress stream. Returns the unsubscribe. */
  onRunActivity(runId: string, listener: (activity: RunActivity) => void): () => void;
  /** Internal only: the Snapshots Task's extension point. */
  registerAfterRun(name: string, hook: AfterRunHook): void;
}

/** What the progress stream of one run receives, always after the commit (platform 0011). */
export type RunActivity =
  | { readonly type: "log"; readonly line: { readonly seq: number; readonly at: string; readonly kind: RunLogKind; readonly text: string } }
  | { readonly type: "progress"; readonly progress: RunProgress; readonly logSeq: number }
  | { readonly type: "state"; readonly run: RunDetail }
  | { readonly type: "end"; readonly run: RunDetail };

/** `services.sync` (Plan E). */
export interface SyncService {
  /** Resolves after `disks.ready`, once queued runs took their leases again and running runs reattached or failed. */
  readonly ready: Promise<void>;
  readonly jobs: JobService;
  readonly runs: RunService;
  /** Stops the workers and timers and aborts the hooks; the helper keeps its runs. */
  close(): Promise<void>;
}
