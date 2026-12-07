import { runEventSchema, runLogRoute, type RunDetail, type RunLogLine } from "@notlost/contracts";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { fetchJson } from "../fetch-json.ts";
import { writeRunProgress } from "./sync-cache.ts";
import {
  appendLiveLog,
  invalidateSync,
  readLiveLog,
  runQueryKey,
  runUrl,
  SYNC_POLL_MS,
  useLiveLog,
  type SyncConnection,
} from "./sync-queries.ts";
import { parseStreamEvent, RECONNECT_MS } from "./stream-event.ts";

/** The progress stream's state: `ended` once it sent `run.end`, after which nothing more comes. */
export type RunStreamState = SyncConnection | "ended";

export interface RunEventsOptions {
  /** The newest log line seq the screen already shows (from `useRunLog`), so the stream sends only newer ones. */
  after?: number;
  /** False to leave the stream closed, such as for a run whose log is gone. Default true. */
  enabled?: boolean;
}

export interface RunEvents {
  state: RunStreamState;
  /** The log lines the stream sent, oldest first, past `after`. */
  lines: RunLogLine[];
}

export function runEventsUrl(runId: string, after: number): string {
  return after > 0 ? `${runUrl(runId, "/events")}?after=${after}` : runUrl(runId, "/events");
}

function newestSeq(queryClient: QueryClient, runId: string, after: number): number {
  return Math.max(after, readLiveLog(queryClient, runId).at(-1)?.seq ?? 0);
}

/**
 * Opens the progress stream of one run (`GET /api/runs/:runId/events`): `run.state` replaces the cached run
 * detail, `run.progress` patches its progress, `run.log` appends to the live log (returned as `lines`) and
 * `run.end` closes the stream and asks the jobs, runs and notices again. The browser resumes a dropped stream with
 * Last-Event-ID by itself; a new stream (on mount, or after the browser gave up) asks with `?after=` the newest
 * line already shown. While the stream is down the run and its new log lines are polled every `SYNC_POLL_MS`.
 */
export function useRunEvents(runId: string, { after = 0, enabled = true }: RunEventsOptions = {}): RunEvents {
  const queryClient = useQueryClient();
  const lines = useLiveLog(runId);
  const [state, setState] = useState<RunStreamState>(() => (typeof EventSource === "undefined" ? "down" : "connecting"));
  // A later `after` (the stored log loaded again) only matters to the next stream; it doesn't reopen this one.
  const afterRef = useRef(after);
  useEffect(() => {
    afterRef.current = after;
  });

  useEffect(() => {
    if (!enabled || typeof EventSource === "undefined") return undefined;
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let ended = false;

    const onMessage = (message: Event) => {
      const event = parseStreamEvent(runEventSchema, message);
      if (event === undefined) return;
      switch (event.type) {
        case "run.state":
          queryClient.setQueryData(runQueryKey(runId), event.run);
          break;
        case "run.progress":
          writeRunProgress(queryClient, event.runId, event.progress);
          break;
        case "run.log":
          appendLiveLog(queryClient, runId, [event.line]);
          break;
        case "run.end":
          ended = true;
          source?.close();
          setState("ended");
          void invalidateSync(queryClient);
          break;
      }
    };

    const connect = () => {
      retry = undefined;
      const current = new EventSource(runEventsUrl(runId, newestSeq(queryClient, runId, afterRef.current)));
      source = current;
      current.addEventListener("open", () => setState("open"));
      current.addEventListener("error", () => {
        if (ended) return;
        setState("down");
        if (current.readyState !== EventSource.CLOSED || retry !== undefined) return;
        current.close();
        retry = setTimeout(connect, RECONNECT_MS);
      });
      for (const type of ["run.state", "run.progress", "run.log", "run.end"]) current.addEventListener(type, onMessage);
    };

    connect();
    return () => {
      clearTimeout(retry);
      source?.close();
    };
  }, [queryClient, runId, enabled]);

  // While the stream is down: ask for the run and the lines after the newest one shown.
  useEffect(() => {
    if (!enabled || state !== "down") return undefined;
    const poll = async () => {
      if (queryClient.getQueryData<RunDetail>(runQueryKey(runId))?.endedAt) return;
      void queryClient.invalidateQueries({ queryKey: runQueryKey(runId) });
      try {
        const page = await fetchJson(
          runLogRoute.response,
          `${runUrl(runId, "/log")}?after=${newestSeq(queryClient, runId, afterRef.current)}`,
        );
        appendLiveLog(queryClient, runId, page.lines);
      } catch {
        // The next poll or the stream tries again.
      }
    };
    const timer = setInterval(() => void poll(), SYNC_POLL_MS);
    return () => clearInterval(timer);
  }, [queryClient, runId, enabled, state]);

  return { state, lines: lines.filter((line) => line.seq > after) };
}
