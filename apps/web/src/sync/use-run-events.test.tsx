import type { RunDetail } from "@notlost/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installEventSource, mockApi, MockEventSource } from "../../test/index.ts";
import { RECONNECT_MS } from "./stream-event.ts";
import { liveLogQueryKey, runQueryKey, SYNC_POLL_MS } from "./sync-queries.ts";
import { makeLogLine, makeRunDetail } from "./test-helpers.ts";
import { useRunEvents, type RunEventsOptions } from "./use-run-events.ts";

function setup(options: RunEventsOptions = {}, queryClient = new QueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: queryClient }, children);
  const hook = renderHook(() => useRunEvents("r1", options), { wrapper });
  return { queryClient, ...hook };
}

const log = (seq: number) => act(() => MockEventSource.latest().emit("run.log", { type: "run.log", line: makeLogLine(seq) }));

describe("useRunEvents", () => {
  beforeEach(installEventSource);
  afterEach(() => vi.useRealTimers());

  it("opens the run's progress stream and closes it on unmount", () => {
    const { unmount } = setup();
    expect(MockEventSource.latest().url).toBe("/api/runs/r1/events");
    unmount();
    expect(MockEventSource.latest().closed).toBe(true);
  });

  it("appends log lines, once each", async () => {
    const { result } = setup();
    log(1);
    log(2);
    log(2);
    await waitFor(() => expect(result.current.lines.map((line) => line.seq)).toEqual([1, 2]));
  });

  it("asks with after= the newest line it already has, on a fresh mount", () => {
    const first = setup();
    log(1);
    log(2);
    log(3);
    first.unmount();

    const second = setup({}, first.queryClient);
    expect(MockEventSource.latest().url).toBe("/api/runs/r1/events?after=3");
    expect(second.result.current.lines.map((line) => line.seq)).toEqual([1, 2, 3]);
  });

  it("asks with after= the newest stored line the screen shows, and returns only newer lines", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(liveLogQueryKey("r1"), [makeLogLine(1)]);
    const { result } = setup({ after: 40 }, queryClient);
    expect(MockEventSource.latest().url).toBe("/api/runs/r1/events?after=40");
    log(41);
    await waitFor(() => expect(result.current.lines.map((line) => line.seq)).toEqual([41]));
  });

  it("replaces the detail on run.state and patches its progress on run.progress", () => {
    const { queryClient } = setup();
    const run = makeRunDetail({ logSeq: 5 });
    act(() => MockEventSource.latest().emit("run.state", { type: "run.state", run }));
    expect(queryClient.getQueryData(runQueryKey("r1"))).toEqual(run);

    const progress = { bytes: 10, percent: 1, bytesPerSecond: 2, files: 1, deleted: 0, currentFile: null };
    act(() => MockEventSource.latest().emit("run.progress", { type: "run.progress", runId: "r1", progress }));
    expect(queryClient.getQueryData<RunDetail>(runQueryKey("r1"))?.progress).toEqual(progress);
  });

  it("closes on run.end and asks the jobs, runs and notices again", () => {
    const { queryClient, result } = setup();
    const spy = vi.spyOn(queryClient, "invalidateQueries");
    act(() => MockEventSource.latest().emit("run.end", { type: "run.end", runId: "r1", status: "succeeded" }));
    expect(result.current.state).toBe("ended");
    expect(MockEventSource.latest().closed).toBe(true);
    expect(spy.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(expect.arrayContaining([["jobs"], ["runs"], ["notices"]]));
  });

  it("polls the run and its new lines while the stream is down", async () => {
    vi.useFakeTimers();
    const calls = mockApi({
      "GET /api/runs/r1/log": () =>
        Response.json({ lines: [makeLogLine(3), makeLogLine(4)], hasOlder: false, logSeq: 4, logTrimmed: 0, logRemovedAt: null }),
    });
    const { result, queryClient } = setup();
    queryClient.setQueryData(runQueryKey("r1"), makeRunDetail());
    log(2);
    const spy = vi.spyOn(queryClient, "invalidateQueries");

    act(() => MockEventSource.latest().fail());
    expect(result.current.state).toBe("down");
    await act(() => vi.advanceTimersByTimeAsync(SYNC_POLL_MS));
    expect(calls.map((call) => call.url)).toContain("/api/runs/r1/log?after=2");
    expect(spy).toHaveBeenCalledWith({ queryKey: runQueryKey("r1") });
    // The cache tells its readers on the next tick.
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current.lines.map((line) => line.seq)).toEqual([2, 3, 4]);

    // Open again: no more polling.
    act(() => MockEventSource.latest().open());
    const before = calls.length;
    await act(() => vi.advanceTimersByTimeAsync(SYNC_POLL_MS * 2));
    expect(calls.length).toBe(before);
  });

  it("opens a new stream after the browser gave up, from the newest line", () => {
    vi.useFakeTimers();
    setup();
    log(9);
    act(() => MockEventSource.latest().giveUp());
    act(() => {
      vi.advanceTimersByTime(RECONNECT_MS);
    });
    expect(MockEventSource.instances).toHaveLength(2);
    expect(MockEventSource.latest().url).toBe("/api/runs/r1/events?after=9");
  });
});
