import {
  cancelRunRoute,
  createJobRoute,
  deleteJobRoute,
  diskQueueRoute,
  getJobRoute,
  getRunRoute,
  listJobsRoute,
  listRunsQuerySchema,
  listRunsRoute,
  markRunSeenRoute,
  markRunsSeenRoute,
  runLogRoute,
  scheduleTimelineRoute,
  startRunRoute,
  updateJobRoute,
  upcomingRunsRoute,
  type CreateJobBody,
  type JobDetail,
  type ListRunsQuery,
  type MarkRunsSeenBody,
  type RunLogLine,
  type RunLogQuery,
  type RunPage,
  type StartRunBody,
  type UpcomingRunsQuery,
  type UpdateJobBody,
} from "@notlost/contracts";
import { keepPreviousData, queryOptions, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, use } from "react";
import { fetchJson, sendJson, sendJsonFor } from "../fetch-json.ts";
import { noticesQueryKey } from "../frame/index.ts";

// ---------------------------------------------------------------------------------------------------------------
// Keys and URLs
// ---------------------------------------------------------------------------------------------------------------

/** Every job query: the lists and the details. */
export const jobsQueryKey = ["jobs"] as const;
export const jobListsQueryKey = [...jobsQueryKey, "list"] as const;
export const jobListQueryKey = ({ diskId, poolId }: JobsQuery = {}) =>
  [...jobListsQueryKey, { diskId: diskId ?? null, poolId: poolId ?? null }] as const;
export const jobQueryKey = (jobId: string) => [...jobsQueryKey, "detail", jobId] as const;
/** Each enabled job's next scheduled run: under the jobs, so whatever asks for the jobs again asks for these too. */
export const upcomingRunsQueryKey = [...jobsQueryKey, "upcoming"] as const;
export const upcomingRunsQueryKeyOf = (query: UpcomingRunsQuery) => [...upcomingRunsQueryKey, query] as const;
/** The Schedule card's occurrences and runs: under the jobs too, so a run that ends or a job that changes asks again. */
export const scheduleTimelineQueryKey = [...jobsQueryKey, "timeline"] as const;
export const scheduleTimelineQueryKeyOf = (query: ScheduleTimelineKey) =>
  [...scheduleTimelineQueryKey, { window: query.window, diskId: query.diskId ?? null, poolId: query.poolId ?? null }] as const;

/** Every run query: pages, details, stored log pages and disk queues. The live log lines are kept apart. */
export const runsQueryKey = ["runs"] as const;
export const runPagesQueryKey = [...runsQueryKey, "list"] as const;
export const runPageQueryKey = (query: ListRunsQuery) => [...runPagesQueryKey, query] as const;
export const runQueryKey = (runId: string) => [...runsQueryKey, "detail", runId] as const;
export const runLogQueryKey = (runId: string, query: Partial<RunLogQuery> = {}) => [...runsQueryKey, "log", runId, query] as const;
export const diskQueuesQueryKey = [...runsQueryKey, "queue"] as const;
export const diskQueueQueryKey = (diskId: string) => [...diskQueuesQueryKey, diskId] as const;

/**
 * The log lines the progress stream sent, oldest first. It is outside `runsQueryKey`, so invalidating the runs
 * doesn't drop the lines a Run screen has already shown.
 */
export const liveLogQueryKey = (runId: string) => ["run-live-log", runId] as const;

export const jobUrl = (jobId: string, action = "") => `/api/jobs/${encodeURIComponent(jobId)}${action}`;
export const runUrl = (runId: string, action = "") => `/api/runs/${encodeURIComponent(runId)}${action}`;

function withQuery(path: string, query: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
  const text = params.toString();
  return text === "" ? path : `${path}?${text}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Live connection
// ---------------------------------------------------------------------------------------------------------------

/** How often a sync query asks again while the live connection is down. */
export const SYNC_POLL_MS = 5000;

export type SyncConnection = "connecting" | "open" | "down";

/** The state of the runs stream (`useRunsEvents`); outside a provider the queries poll. */
export const SyncConnectionContext = createContext<SyncConnection>("down");

/** The refetch interval of the sync queries: they poll only while the runs stream is down. */
export function useSyncPollInterval(): number | false {
  return use(SyncConnectionContext) === "down" ? SYNC_POLL_MS : false;
}

// ---------------------------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------------------------

export interface JobsQuery {
  /** Only the jobs that copy to this disk. */
  diskId?: string | undefined;
  /** Only the jobs that copy to this pool. */
  poolId?: string | undefined;
}

export function useJobs({ diskId, poolId }: JobsQuery = {}) {
  const refetchInterval = useSyncPollInterval();
  return useQuery({
    queryKey: jobListQueryKey({ diskId, poolId }),
    queryFn: () => fetchJson(listJobsRoute.response, withQuery(listJobsRoute.path, { diskId, poolId })),
    refetchInterval,
  });
}

export function useJob(jobId: string) {
  const refetchInterval = useSyncPollInterval();
  return useQuery({
    queryKey: jobQueryKey(jobId),
    queryFn: () => fetchJson(getJobRoute.response, jobUrl(jobId)),
    refetchInterval,
  });
}

/** How often the Overview's next scheduled runs ask again, live connection or not, so a time that passed drops off. */
export const UPCOMING_REFRESH_MS = 60_000;

export interface UpcomingRunsOptions {
  /** Asks again this often even while the runs stream is open. */
  refreshMs?: number;
}

/** Each enabled job's next scheduled run, soonest first: of every disk, or of one with `diskId`. */
export function useUpcomingRuns(query: UpcomingRunsQuery, { refreshMs }: UpcomingRunsOptions = {}) {
  const pollInterval = useSyncPollInterval();
  const pollsSooner = pollInterval !== false && (refreshMs === undefined || pollInterval < refreshMs);
  const refetchInterval = pollsSooner || refreshMs === undefined ? pollInterval : refreshMs;
  return useQuery({
    queryKey: upcomingRunsQueryKeyOf(query),
    queryFn: () => fetchJson(upcomingRunsRoute.response, withQuery(upcomingRunsRoute.path, { ...query })),
    refetchInterval,
  });
}

/** The Schedule card's window: a day around now, or the day before and the 6 days after it. */
export type TimelineWindow = "day" | "week";

export interface ScheduleTimelineKey {
  window: TimelineWindow;
  /** Only this disk's jobs and runs. */
  diskId?: string | undefined;
  /** Only this pool's jobs and runs. */
  poolId?: string | undefined;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** The window's ends around `now`, epoch ms: Day is now − 12 h … now + 12 h, Week is now − 1 day … now + 6 days. */
export function timelineWindowBounds(kind: TimelineWindow, now: number): { from: number; to: number } {
  return kind === "day" ? { from: now - 12 * HOUR_MS, to: now + 12 * HOUR_MS } : { from: now - DAY_MS, to: now + 6 * DAY_MS };
}

/**
 * The scheduled occurrences and the runs in a window around now. The window is worked out at each fetch, so it moves
 * forward as the query asks again: when a run ends, when a job changes, and every `UPCOMING_REFRESH_MS`.
 */
export function useScheduleTimeline(query: ScheduleTimelineKey) {
  const pollInterval = useSyncPollInterval();
  const refetchInterval = pollInterval !== false && pollInterval < UPCOMING_REFRESH_MS ? pollInterval : UPCOMING_REFRESH_MS;
  return useQuery({
    queryKey: scheduleTimelineQueryKeyOf(query),
    queryFn: () => {
      const { from, to } = timelineWindowBounds(query.window, Date.now());
      const params = { from: new Date(from).toISOString(), to: new Date(to).toISOString(), diskId: query.diskId, poolId: query.poolId };
      return fetchJson(scheduleTimelineRoute.response, withQuery(scheduleTimelineRoute.path, params));
    },
    refetchInterval,
  });
}

/** The query `useRuns` asks with, defaults filled in: it is also its cache key. */
export function runsQueryOf(query: Partial<ListRunsQuery> = {}): ListRunsQuery {
  return listRunsQuerySchema.parse(query);
}

/** One page of the run history, newest queued first; keeps the page it has while the next one loads. */
export function useRuns(query: Partial<ListRunsQuery> = {}) {
  const refetchInterval = useSyncPollInterval();
  const full = runsQueryOf(query);
  return useQuery({
    queryKey: runPageQueryKey(full),
    queryFn: () => fetchJson(listRunsRoute.response, withQuery(listRunsRoute.path, full)),
    placeholderData: keepPreviousData,
    refetchInterval,
  });
}

/**
 * The first page of unseen notices, newest first. It sits under `noticesQueryKey`, so whatever asks for the notice
 * count again (a run that ended, Mark seen) asks for these too.
 */
export const noticeListQueryKey = [...noticesQueryKey, "list"] as const;

export function useNotices() {
  const refetchInterval = useSyncPollInterval();
  return useQuery({
    queryKey: noticeListQueryKey,
    queryFn: () => fetchJson(listRunsRoute.response, withQuery(listRunsRoute.path, runsQueryOf({ filter: "notices" }))),
    refetchInterval,
  });
}

/** Takes a notice marked seen off the list at once, before the list is asked for again. */
export function dropNotice(queryClient: QueryClient, runId: string): void {
  queryClient.setQueryData<RunPage>(noticeListQueryKey, (page) => {
    if (page?.runs.some((run) => run.id === runId) !== true) return page;
    const counts = { ...page.counts, notices: Math.max(0, page.counts.notices - 1) };
    return { ...page, runs: page.runs.filter((run) => run.id !== runId), counts };
  });
}

/** One run with its steps and settings. `useRunEvents` keeps it live while a Run screen is open. */
export function useRun(runId: string) {
  const refetchInterval = useSyncPollInterval();
  return useQuery({
    queryKey: runQueryKey(runId),
    queryFn: () => fetchJson(getRunRoute.response, runUrl(runId)),
    refetchInterval: (query) => (query.state.data?.endedAt === null ? refetchInterval : false),
  });
}

/** The query of one page of a run's stored log, for `useRunLog` and for `useQueries` over several older pages. */
export function runLogQueryOptions(runId: string, query: Partial<RunLogQuery> = {}) {
  return queryOptions({
    queryKey: runLogQueryKey(runId, query),
    queryFn: () => fetchJson(runLogRoute.response, withQuery(runUrl(runId, "/log"), query)),
  });
}

/** A page of a run's stored log: by default its newest lines. */
export function useRunLog(runId: string, query: Partial<RunLogQuery> = {}) {
  return useQuery({ ...runLogQueryOptions(runId, query), placeholderData: keepPreviousData });
}

/** The disk's queue: the running run and the queued ones, in the order they run. */
export function useDiskQueue(diskId: string) {
  const refetchInterval = useSyncPollInterval();
  return useQuery({
    queryKey: diskQueueQueryKey(diskId),
    queryFn: () => fetchJson(diskQueueRoute.response, `/api/disks/${encodeURIComponent(diskId)}/queue`),
    refetchInterval,
  });
}

/** The live log lines a Run screen has from the progress stream (`useRunEvents` writes them). */
export function useLiveLog(runId: string): RunLogLine[] {
  const queryClient = useQueryClient();
  const live = useQuery({
    queryKey: liveLogQueryKey(runId),
    queryFn: () => readLiveLog(queryClient, runId),
    initialData: () => readLiveLog(queryClient, runId),
    staleTime: Number.POSITIVE_INFINITY,
  });
  return live.data;
}

export function readLiveLog(queryClient: QueryClient, runId: string): RunLogLine[] {
  return queryClient.getQueryData<RunLogLine[]>(liveLogQueryKey(runId)) ?? [];
}

/** Appends lines newer than the newest one kept, so a replay never shows a line twice. */
export function appendLiveLog(queryClient: QueryClient, runId: string, lines: readonly RunLogLine[]): void {
  if (lines.length === 0) return;
  queryClient.setQueryData<RunLogLine[]>(liveLogQueryKey(runId), (kept = []) => {
    const newest = kept.at(-1)?.seq ?? 0;
    const fresh = lines.filter((line) => line.seq > newest).toSorted((a, b) => a.seq - b.seq);
    return fresh.length === 0 ? kept : [...kept, ...fresh];
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------------------------

/** After a run starts, ends or is marked seen: the jobs, the runs and the notice count ask again. */
export function invalidateSync(queryClient: QueryClient): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: jobsQueryKey }),
    queryClient.invalidateQueries({ queryKey: runsQueryKey }),
    queryClient.invalidateQueries({ queryKey: noticesQueryKey }),
  ]).then(() => undefined);
}

/** After a job is created or changed: the lists, the next scheduled runs and the Schedule card ask again. */
function invalidateJobLists(queryClient: QueryClient): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: jobListsQueryKey }),
    queryClient.invalidateQueries({ queryKey: upcomingRunsQueryKey }),
    queryClient.invalidateQueries({ queryKey: scheduleTimelineQueryKey }),
  ]).then(() => undefined);
}

export function useCreateJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateJobBody) => sendJsonFor(createJobRoute.response, "POST", createJobRoute.path, body),
    onSuccess: (job) => {
      queryClient.setQueryData<JobDetail>(jobQueryKey(job.id), job);
      return invalidateJobLists(queryClient);
    },
  });
}

export function useUpdateJob(jobId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateJobBody) => sendJsonFor(updateJobRoute.response, "PATCH", jobUrl(jobId), body),
    onSuccess: (job) => {
      queryClient.setQueryData<JobDetail>(jobQueryKey(job.id), job);
      return invalidateJobLists(queryClient);
    },
  });
}

/** Enable or Disable, from a list where the job's id is known only at the click. */
export function useSetJobEnabled() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ jobId, enabled }: { jobId: string; enabled: boolean }) =>
      sendJsonFor(updateJobRoute.response, "PATCH", jobUrl(jobId), { enabled } satisfies UpdateJobBody),
    onSuccess: (job) => {
      queryClient.setQueryData<JobDetail>(jobQueryKey(job.id), job);
      return invalidateJobLists(queryClient);
    },
  });
}

export function useDeleteJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (jobId: string) => sendJson(deleteJobRoute.method, jobUrl(jobId)),
    // Its runs keep their history but lose their job; its notices go with it. Not awaited: the screen moves on at once.
    onSettled: () => void invalidateSync(queryClient),
  });
}

export interface StartRunInput extends StartRunBody {
  jobId: string;
}

export function useStartRun() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ jobId, ...body }: StartRunInput) => sendJsonFor(startRunRoute.response, "POST", jobUrl(jobId, "/runs"), body),
    // Not awaited: the screen opens the run at once.
    onSettled: () => void invalidateSync(queryClient),
  });
}

export function useCancelRun() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => sendJson(cancelRunRoute.method, runUrl(runId, "/cancel")),
    onSettled: () => invalidateSync(queryClient),
  });
}

export function useMarkRunSeen() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) => sendJson(markRunSeenRoute.method, runUrl(runId, "/seen")),
    onSettled: () => invalidateSync(queryClient),
  });
}

/** Mark seen for several runs, or `{ all: true }` for Mark all seen. */
export function useMarkRunsSeen() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: MarkRunsSeenBody) => sendJson(markRunsSeenRoute.method, markRunsSeenRoute.path, body),
    onSettled: () => invalidateSync(queryClient),
  });
}
