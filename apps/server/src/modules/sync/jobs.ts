import {
  createJobBodySchema,
  jobFieldOfPath,
  normalizeSchedule,
  updateJobBodySchema,
  type CreateJobBody,
  type JobDetail,
  type JobField,
  type JobSummary,
  type Schedule,
  type UpdateJobBody,
} from "@notlost/contracts";
import type { Database, PoolScope, SmbShareChange, SyncJobChange, SyncJobWithShare } from "@notlost/core";
import {
  deleteSyncJob,
  findActiveRunForJob,
  findSyncJobIdByName,
  getPool,
  getSyncJob,
  insertSyncJob,
  lastEndedRunForJob,
  listJobDestinations,
  listSyncJobs,
  updateSyncJob,
} from "@notlost/core";
import type { z } from "zod";
import type { Clock } from "../../clock.ts";
import { HelperError, HelperUnavailable, type HelperClient } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import { poolAuditSubject } from "../audit/pool-subject.ts";
import { createScheduleService, hostTimeZone, readSchedule, type ScheduleService } from "./schedules/index.ts";
import { SyncError, type EncryptPassword, type JobService } from "./types.ts";
import { poolDiskIdsIn, type PoolDiskIds } from "./pool-disks.ts";
import { toJobDetail, toJobSummary, type JobRuns } from "./views.ts";

export interface JobServiceDeps {
  readonly database: Database;
  readonly clock: Clock;
  readonly audit: Pick<AuditLog, "record">;
  /** Default: `encryptWithHelper(helper)`. One of `helper` or `encryptPassword` is required. */
  readonly encryptPassword?: EncryptPassword;
  readonly helper?: HelperClient;
  /** Whether the job has a queued or running run. Default: its active run in the database. */
  readonly isBusy?: (jobId: string) => boolean;
  /** Default `crypto.randomUUID`. */
  readonly newId?: () => string;
  /** Fills `nextRunAt`. Default: a schedule service in the host's time zone. */
  readonly schedules?: Pick<ScheduleService, "nextRun">;
}

/** The helper's `secrets.encrypt`: the blob is bound to the share id, address and user name. */
export function encryptWithHelper(helper: HelperClient): EncryptPassword {
  return async (input) => (await helper.call("secrets.encrypt", input)).ciphertext;
}

export function createJobService(deps: JobServiceDeps): JobService {
  const encryptPassword = deps.encryptPassword ?? (deps.helper === undefined ? undefined : encryptWithHelper(deps.helper));
  if (encryptPassword === undefined) throw new Error("A job service needs a helper or an encryptPassword.");
  return new Jobs(deps, encryptPassword);
}

function invalidRequest(error: z.ZodError): SyncError {
  const fields: Partial<Record<JobField, string>> = {};
  for (const issue of error.issues) {
    const field = jobFieldOfPath(issue.path);
    if (field !== undefined && fields[field] === undefined) fields[field] = issue.message;
  }
  const message = Object.values(fields)[0] ?? error.issues[0]?.message ?? "The request is not valid.";
  return new SyncError("invalid-request", message, { fields });
}

function parse<Schema extends z.ZodType>(schema: Schema, input: unknown): z.output<Schema> {
  const result = schema.safeParse(input);
  if (!result.success) throw invalidRequest(result.error);
  return result.data;
}

const parts = (path: string): string[] => path.split("/");

/** Equal, inside or around, compared by whole path parts. */
function overlaps(a: string, b: string): boolean {
  const left = parts(a);
  const right = parts(b);
  const shared = Math.min(left.length, right.length);
  return left.slice(0, shared).every((part, index) => part === right[index]);
}

class Jobs implements JobService {
  readonly #database: Database;
  readonly #clock: Clock;
  readonly #audit: Pick<AuditLog, "record">;
  readonly #encrypt: EncryptPassword;
  readonly #isBusy: (jobId: string) => boolean;
  readonly #newId: () => string;
  readonly #schedules: Pick<ScheduleService, "nextRun">;
  readonly #diskIds: PoolDiskIds;
  readonly #listeners = new Set<() => void>();

  constructor(deps: JobServiceDeps, encrypt: EncryptPassword) {
    this.#database = deps.database;
    this.#clock = deps.clock;
    this.#audit = deps.audit;
    this.#encrypt = encrypt;
    this.#isBusy = deps.isBusy ?? ((jobId) => findActiveRunForJob(deps.database.db, jobId) !== undefined);
    this.#newId = deps.newId ?? (() => crypto.randomUUID());
    this.#schedules = deps.schedules ?? createScheduleService({ database: deps.database, clock: deps.clock, timeZone: hostTimeZone() });
    this.#diskIds = poolDiskIdsIn(deps.database.db);
  }

  list(filter: PoolScope = {}): JobSummary[] {
    return listSyncJobs(this.#database.db, filter).map((job) =>
      toJobSummary(job, this.#runs(job.job.id), this.#schedules.nextRun(job.job.id), this.#diskIds),
    );
  }

  get(jobId: string): JobDetail | null {
    const job = getSyncJob(this.#database.db, jobId);
    return job === undefined ? null : toJobDetail(job, this.#runs(jobId), this.#schedules.nextRun(jobId), this.#diskIds);
  }

  onChange(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  async create(input: CreateJobBody): Promise<JobDetail> {
    const body = parse(createJobBodySchema, input);
    const check = (): void => {
      this.#checkPool(body.poolId);
      this.#checkName(body.name, undefined);
      this.#checkOverlap(body.poolId, body.destinationPath, undefined);
    };
    // Before encrypting, to refuse without a helper call; and again after it, in the same synchronous step as the
    // insert, since another create or edit may have taken the name or the folder while the helper answered.
    check();

    const shareId = this.#newId();
    const jobId = this.#newId();
    const encryptedPassword = await this.#encryptFor({
      shareId,
      address: body.address,
      username: body.username,
      plaintext: body.password,
    });
    check();
    const now = this.#clock().toISOString();
    insertSyncJob(this.#database.db, {
      share: { id: shareId, address: body.address, username: body.username, encryptedPassword, createdAt: now, updatedAt: now },
      job: {
        id: jobId,
        name: body.name,
        shareId,
        sourceSubpath: body.sourceSubpath,
        poolId: body.poolId,
        destinationPath: body.destinationPath,
        mirror: body.mirror,
        automaticSnapshots: body.automaticSnapshots,
        excludes: [...body.excludes],
        enabled: body.enabled,
        schedule: body.schedule === null ? null : normalizeSchedule(body.schedule),
        scheduleSetAt: now,
        createdAt: now,
        updatedAt: now,
      },
    });
    this.#changed();
    return this.#detail(jobId);
  }

  async update(jobId: string, patch: UpdateJobBody): Promise<JobDetail> {
    const body = parse(updateJobBodySchema, patch);
    const current = getSyncJob(this.#database.db, jobId);
    if (current === undefined) throw notFound();

    // The job is read again for each check: another edit may have moved it to another Pool or folder meanwhile.
    const check = (): void => {
      const latest = getSyncJob(this.#database.db, jobId);
      if (latest === undefined) throw notFound();
      if (body.poolId !== undefined) this.#checkPool(body.poolId);
      if (body.name !== undefined) this.#checkName(body.name, jobId);
      if (body.poolId !== undefined || body.destinationPath !== undefined) {
        this.#checkOverlap(body.poolId ?? latest.job.poolId, body.destinationPath ?? latest.job.destinationPath, jobId);
      }
    };
    check();

    const address = body.address ?? current.share.address;
    const username = body.username ?? current.share.username;
    const password = body.password ?? "";
    const credentialsChanged = address !== current.share.address || username !== current.share.username;
    if (credentialsChanged && password === "") {
      throw new SyncError("password-required", "Enter the password again to change the address or the user name.", {
        fields: { password: "Enter the password." },
      });
    }

    const now = this.#clock().toISOString();
    const share: SmbShareChange = {};
    if (password !== "") {
      share.encryptedPassword = await this.#encryptFor({ shareId: current.share.id, address, username, plaintext: password });
      // Another call may have changed things while the helper answered; checked again in the step that writes.
      check();
    }
    // A new blob is bound to this address and user name, so they are written with it, even when another edit changed
    // them while the helper answered.
    if (credentialsChanged || share.encryptedPassword !== undefined) {
      share.address = address;
      share.username = username;
    }
    if (Object.keys(share).length > 0) share.updatedAt = now;

    const job: SyncJobChange = { updatedAt: now };
    if (body.name !== undefined) job.name = body.name;
    if (body.sourceSubpath !== undefined) job.sourceSubpath = body.sourceSubpath;
    if (body.poolId !== undefined) job.poolId = body.poolId;
    if (body.destinationPath !== undefined) job.destinationPath = body.destinationPath;
    if (body.mirror !== undefined) job.mirror = body.mirror;
    if (body.automaticSnapshots !== undefined) job.automaticSnapshots = body.automaticSnapshots;
    if (body.excludes !== undefined) job.excludes = [...body.excludes];
    if (body.enabled !== undefined) job.enabled = body.enabled;
    const schedule = body.schedule === undefined || body.schedule === null ? body.schedule : normalizeSchedule(body.schedule);
    if (schedule !== undefined && !sameSchedule(schedule, readSchedule(current.job.schedule))) job.schedule = schedule;
    // The catch-up baseline (sync 0002): times missed before a schedule change or while disabled are never caught up.
    if (job.schedule !== undefined || (body.enabled === true && !current.job.enabled)) job.scheduleSetAt = now;

    if (!updateSyncJob(this.#database.db, jobId, { job, share })) throw notFound();
    this.#changed();
    return this.#detail(jobId);
  }

  async delete(jobId: string): Promise<void> {
    const job = getSyncJob(this.#database.db, jobId);
    if (job === undefined) throw notFound();
    if (this.#isBusy(jobId)) {
      throw new SyncError("job-busy", `"${job.job.name}" has a run queued or running. Cancel it first.`);
    }

    // The audit screen shows the detail as it is, so it is a sentence like the other entries', not JSON.
    const subject = `job "${job.job.name}" (${job.share.address} to ${job.job.destinationPath})`;
    const auditSubject = poolAuditSubject(this.#database.db, { id: job.job.poolId, name: job.poolName });
    const record = (result: "succeeded" | "failed", detail: string): void => {
      this.#audit.record({ action: "sync-job-delete", ...auditSubject, result, detail });
    };
    let deleted: boolean;
    try {
      deleted = deleteSyncJob(this.#database.db, jobId);
    } catch (error) {
      record("failed", `Deleting ${subject} failed: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
    if (!deleted) throw notFound();
    record("succeeded", `Deleted ${subject}.`);
    this.#changed();
  }

  #runs(jobId: string): JobRuns {
    return {
      activeRun: findActiveRunForJob(this.#database.db, jobId),
      lastRun: lastEndedRunForJob(this.#database.db, jobId),
    };
  }

  #detail(jobId: string): JobDetail {
    const job: SyncJobWithShare | undefined = getSyncJob(this.#database.db, jobId);
    if (job === undefined) throw notFound();
    return toJobDetail(job, this.#runs(jobId), this.#schedules.nextRun(jobId), this.#diskIds);
  }

  #checkPool(poolId: string): void {
    if (getPool(this.#database.db, poolId) === undefined) {
      throw new SyncError("invalid-request", "Choose a disk that exists.", { fields: { poolId: "Choose a disk that exists." } });
    }
  }

  #checkName(name: string, selfId: string | undefined): void {
    const holder = findSyncJobIdByName(this.#database.db, name);
    if (holder !== undefined && holder !== selfId) {
      throw new SyncError("name-in-use", `A job named "${name}" already exists.`, { fields: { name: "This name is already used." } });
    }
  }

  /** Only within one Pool: jobs on different Pools never overlap, as their files are in different pools (sync 0008). */
  #checkOverlap(poolId: string, destinationPath: string, selfId: string | undefined): void {
    const other = listJobDestinations(this.#database.db, poolId).find(
      (destination) => destination.id !== selfId && overlaps(destination.destinationPath, destinationPath),
    );
    if (other === undefined) return;
    const message = `This folder overlaps the folder of job ${other.name}.`;
    throw new SyncError("destination-overlaps", message, { fields: { destinationPath: message } });
  }

  async #encryptFor(input: Parameters<EncryptPassword>[0]): Promise<string> {
    try {
      return await this.#encrypt(input);
    } catch (error) {
      if (error instanceof HelperUnavailable) {
        throw new SyncError("helper-unavailable", "The helper isn't reachable, so the password can't be saved.", undefined, {
          cause: error,
        });
      }
      if (error instanceof HelperError && error.code === "SecretKeyUnavailable") {
        throw new SyncError("secret-key-unavailable", "The key that protects saved passwords isn't available.", undefined, {
          cause: error,
        });
      }
      throw error;
    }
  }
}

/** Both in their stored form, so key order and weekday order don't count. */
function sameSchedule(a: Schedule | null, b: Schedule | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind !== b.kind || a.time !== b.time) return false;
  if (a.kind === "weekly" && b.kind === "weekly") return a.weekdays.join(",") === b.weekdays.join(",");
  if (a.kind === "monthly" && b.kind === "monthly") return a.day === b.day;
  return true;
}

function notFound(): SyncError {
  return new SyncError("not-found", "There is no such job.");
}
