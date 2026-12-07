import { findActiveRunForJob } from "@notlost/core";
import { createJobService, type JobServiceDeps } from "./jobs.ts";
import { createRunService, type RunServiceDeps } from "./runs/index.ts";
import type { ScheduleService } from "./schedules/index.ts";
import type { SyncService } from "./types.ts";

export { createJobService, encryptWithHelper, type JobServiceDeps } from "./jobs.ts";
export { registerSyncRoutes, type SyncRoutesOptions } from "./routes.ts";
export * from "./schedules/index.ts";
export * from "./types.ts";

/** What the run engine needs, and the schedules that fill each job's next run. */
export interface SyncServiceDeps extends Omit<RunServiceDeps, "nextRun"> {
  readonly schedules: Pick<ScheduleService, "nextRun">;
}

/** `services.sync`: the jobs and the run engine over one database. Neither needs Fastify. */
export function createSyncService(deps: SyncServiceDeps): SyncService {
  const runs = createRunService({ ...deps, nextRun: (jobId) => deps.schedules.nextRun(jobId) });
  const jobDeps: JobServiceDeps = {
    database: deps.database,
    clock: deps.clock,
    audit: deps.audit,
    helper: deps.helper,
    isBusy: (jobId) => findActiveRunForJob(deps.database.db, jobId) !== undefined,
    schedules: deps.schedules,
    ...(deps.newId === undefined ? {} : { newId: deps.newId }),
  };
  return { ready: runs.ready, jobs: createJobService(jobDeps), runs, close: () => runs.close() };
}
