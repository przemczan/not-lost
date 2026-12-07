import type { DiskQueue, JobDetail, RunDetail, RunPage } from "@notlost/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installEventSource, MockEventSource } from "../../test/index.ts";
import { RECONNECT_MS } from "./stream-event.ts";
import {
  diskQueueQueryKey,
  jobListQueryKey,
  jobQueryKey,
  runPageQueryKey,
  runQueryKey,
  runsQueryOf,
  SyncConnectionContext,
  useSyncPollInterval,
} from "./sync-queries.ts";
import { makeEndedRun, makeJob, makeQueue, makeRun, makeRunDetail, makeRunPage, summaryOfJob } from "./test-helpers.ts";
import { useRunsEvents } from "./use-runs-events.ts";

function setup() {
  const queryClient = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: queryClient }, children);
  const hook = renderHook(() => useRunsEvents(), { wrapper });
  return { queryClient, ...hook };
}

const emit = (type: "run.state" | "run.ended", run: ReturnType<typeof makeRun>) =>
  act(() => MockEventSource.latest().emit(type, { type, run }));

describe("useRunsEvents", () => {
  beforeEach(installEventSource);
  afterEach(() => vi.useRealTimers());

  it("opens the runs stream and closes it on unmount", () => {
    const { unmount } = setup();
    expect(MockEventSource.latest().url).toBe("/api/runs/events");
    unmount();
    expect(MockEventSource.latest().closed).toBe(true);
  });

  it("writes a running run into the jobs list, the job, the run pages, the disk queue and the run detail", () => {
    const { queryClient } = setup();
    const job = makeJob();
    const other = makeJob({ id: "j2", name: "Music" });
    const pageQuery = runsQueryOf({ jobId: "j1" });
    queryClient.setQueryData(jobListQueryKey(), { jobs: [summaryOfJob(job), summaryOfJob(other)] });
    queryClient.setQueryData(jobQueryKey("j1"), job);
    queryClient.setQueryData(runPageQueryKey(pageQuery), makeRunPage([makeRun({ status: "queued", step: "queued" })]));
    queryClient.setQueryData(diskQueueQueryKey("d1"), makeQueue({ queued: [makeRun({ status: "queued", step: "queued" })] }));
    queryClient.setQueryData(runQueryKey("r1"), makeRunDetail({ status: "running", step: "copying", logSeq: 7 }));

    const progress = { bytes: 1000, percent: 10, bytesPerSecond: 500, files: 4, deleted: 0, currentFile: "a.jpg" };
    const running = makeRun({ progress });
    emit("run.state", running);

    const jobs = queryClient.getQueryData<{ jobs: JobDetail[] }>(jobListQueryKey())?.jobs;
    expect(jobs?.[0]?.activeRun).toEqual(running);
    expect(jobs?.[1]?.activeRun).toBeNull();
    expect(queryClient.getQueryData<JobDetail>(jobQueryKey("j1"))?.activeRun).toEqual(running);
    expect(queryClient.getQueryData<RunPage>(runPageQueryKey(pageQuery))?.runs).toEqual([running]);
    expect(queryClient.getQueryData<DiskQueue>(diskQueueQueryKey("d1"))).toEqual({ running, queued: [] });
    const detail = queryClient.getQueryData<RunDetail>(runQueryKey("r1"));
    expect(detail?.progress).toEqual(progress);
    // The detail keeps what only it has.
    expect(detail?.logSeq).toBe(7);
  });

  it("asks page 1 again for a new run it should hold, and leaves pages that wouldn't hold it", () => {
    const { queryClient } = setup();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    queryClient.setQueryData(runPageQueryKey(runsQueryOf()), makeRunPage([]));
    queryClient.setQueryData(runPageQueryKey(runsQueryOf({ filter: "failed" })), makeRunPage([]));
    emit("run.state", makeRun({ id: "r5" }));
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith({ queryKey: runPageQueryKey(runsQueryOf()), exact: true });
  });

  it("on run.ended frees the job, sets its last run, and asks the jobs, runs and notices again", () => {
    const { queryClient } = setup();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    queryClient.setQueryData(jobQueryKey("j1"), makeJob({ activeRun: makeRun() }));
    const ended = makeEndedRun({ id: "r1", status: "failed", notice: true });
    emit("run.ended", ended);

    const job = queryClient.getQueryData<JobDetail>(jobQueryKey("j1"));
    expect(job?.activeRun).toBeNull();
    expect(job?.lastRun).toEqual(ended);
    const keys = spy.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toEqual(expect.arrayContaining([["jobs"], ["runs"], ["notices"]]));
  });

  it("ignores events that don't match the contract", () => {
    const { queryClient } = setup();
    queryClient.setQueryData(jobQueryKey("j1"), makeJob());
    act(() => MockEventSource.latest().emit("run.state", { type: "run.state", run: { id: "r1" } }));
    expect(queryClient.getQueryData<JobDetail>(jobQueryKey("j1"))?.activeRun).toBeNull();
  });

  it("polls while the stream is down and stops when it is open", async () => {
    const { result } = setup();
    const poll = renderHook(() => useSyncPollInterval(), {
      wrapper: ({ children }) => createElement(SyncConnectionContext, { value: result.current }, children),
    });
    expect(result.current).toBe("connecting");
    poll.rerender();
    expect(poll.result.current).toBe(false);

    act(() => MockEventSource.latest().fail());
    await waitFor(() => expect(result.current).toBe("down"));
    poll.rerender();
    expect(poll.result.current).toBe(5000);

    act(() => MockEventSource.latest().open());
    await waitFor(() => expect(result.current).toBe("open"));
    poll.rerender();
    expect(poll.result.current).toBe(false);
  });

  it("asks everything again when the stream opens again, as runs may have ended meanwhile", () => {
    const { queryClient } = setup();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    act(() => MockEventSource.latest().open());
    expect(spy).not.toHaveBeenCalled();
    act(() => MockEventSource.latest().fail());
    act(() => MockEventSource.latest().open());
    expect(spy.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(expect.arrayContaining([["jobs"], ["runs"], ["notices"]]));
  });

  it("opens the stream again after the browser gave up, and stops on unmount", () => {
    vi.useFakeTimers();
    const { result, unmount } = setup();
    act(() => MockEventSource.latest().giveUp());
    expect(result.current).toBe("down");
    act(() => {
      vi.advanceTimersByTime(RECONNECT_MS);
    });
    expect(MockEventSource.instances).toHaveLength(2);
    act(() => MockEventSource.latest().giveUp());
    unmount();
    act(() => {
      vi.advanceTimersByTime(RECONNECT_MS * 2);
    });
    expect(MockEventSource.instances).toHaveLength(2);
  });
});
