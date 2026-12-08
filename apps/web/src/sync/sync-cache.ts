import {
  activeRunStatuses,
  listRunsQuerySchema,
  type DiskQueue,
  type JobDetail,
  type JobSummary,
  type ListRunsQuery,
  type RunDetail,
  type RunPage,
  type RunProgress,
  type RunStatus,
  type RunSummary,
} from "@notlost/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { diskQueuesQueryKey, jobListsQueryKey, jobQueryKey, runPagesQueryKey, runQueryKey } from "./sync-queries.ts";

export function isActiveRun(run: Pick<RunSummary, "status">): boolean {
  return (activeRunStatuses as readonly RunStatus[]).includes(run.status);
}

/** The summary fields of a run detail, as the lists and the runs stream carry them. */
export function summaryOfRun(run: RunDetail): RunSummary {
  const {
    steps: _steps,
    plannedSteps: _plannedSteps,
    settings: _settings,
    exitCode: _exitCode,
    snapshotName: _snapshotName,
    snapshotDataset: _snapshotDataset,
    logSeq: _logSeq,
    logTrimmed: _logTrimmed,
    logRemovedAt: _logRemovedAt,
    seen: _seen,
    ...summary
  } = run;
  return summary;
}

function patchJob<Job extends JobSummary>(job: Job, run: RunSummary): Job {
  if (job.id !== run.jobId) return job;
  if (isActiveRun(run)) return { ...job, activeRun: run };
  // It ended: it is the newest ended run, and the job is free unless another run is active.
  return { ...job, activeRun: job.activeRun?.id === run.id ? null : job.activeRun, lastRun: run };
}

/** Whether a run page would hold this run, by its filter and scope. */
export function runPageWouldHold(query: ListRunsQuery, run: RunSummary): boolean {
  if (query.jobId !== undefined && query.jobId !== run.jobId) return false;
  if (query.poolId !== undefined && query.poolId !== run.poolId) return false;
  if (query.diskId !== undefined && !run.diskIds.includes(query.diskId)) return false;
  const holds: Record<ListRunsQuery["filter"], boolean> = {
    all: true,
    active: isActiveRun(run),
    failed: run.status === "failed",
    skipped: run.status === "skipped",
    "dry-run": run.dryRun,
    notices: run.notice,
  };
  return holds[query.filter];
}

function patchQueue(queue: DiskQueue, run: RunSummary): DiskQueue {
  const queued = queue.queued.filter((item) => item.id !== run.id);
  const running = queue.running?.id === run.id ? null : queue.running;
  if (run.status === "running") return { running: run, queued };
  if (run.status === "queued") {
    const index = queue.queued.findIndex((item) => item.id === run.id);
    return { running, queued: index === -1 ? [...queued, run] : queue.queued.map((item) => (item.id === run.id ? run : item)) };
  }
  return { running, queued };
}

/**
 * Writes a run the runs stream sent into every cached place that shows it: the jobs' active and last runs, the
 * run pages, the disk queues and the run's detail. A page that should now hold a run it lacks (a new run on page
 * 1) and a detail whose step changed (its steps list grew) are asked for again instead.
 */
export function writeRunSummary(queryClient: QueryClient, run: RunSummary): void {
  queryClient.setQueriesData<{ jobs: JobSummary[] }>({ queryKey: jobListsQueryKey }, (list) =>
    list === undefined ? list : { jobs: list.jobs.map((job) => patchJob(job, run)) },
  );
  if (run.jobId !== null) {
    queryClient.setQueryData<JobDetail>(jobQueryKey(run.jobId), (job) => (job === undefined ? job : patchJob(job, run)));
  }

  for (const [key, page] of queryClient.getQueriesData<RunPage>({ queryKey: runPagesQueryKey })) {
    if (page === undefined) continue;
    if (page.runs.some((item) => item.id === run.id)) {
      queryClient.setQueryData<RunPage>(key, { ...page, runs: page.runs.map((item) => (item.id === run.id ? run : item)) });
      continue;
    }
    const query = listRunsQuerySchema.safeParse(key[2]);
    if (query.success && query.data.page === 1 && runPageWouldHold(query.data, run)) {
      void queryClient.invalidateQueries({ queryKey: key, exact: true });
    }
  }

  for (const diskId of run.diskIds) {
    queryClient.setQueriesData<DiskQueue>({ queryKey: [...diskQueuesQueryKey, diskId] }, (queue) =>
      queue === undefined ? queue : patchQueue(queue, run),
    );
  }

  const detail = queryClient.getQueryData<RunDetail>(runQueryKey(run.id));
  if (detail !== undefined) {
    queryClient.setQueryData<RunDetail>(runQueryKey(run.id), { ...detail, ...run });
    if (detail.step !== run.step || detail.status !== run.status) void queryClient.invalidateQueries({ queryKey: runQueryKey(run.id) });
  }
}

/** Writes the live numbers of a running copy into its cached detail. */
export function writeRunProgress(queryClient: QueryClient, runId: string, progress: RunProgress): void {
  queryClient.setQueryData<RunDetail>(runQueryKey(runId), (run) => (run === undefined ? run : { ...run, progress }));
}
