import { runsEventSchema, runsEventsRoute } from "@notlost/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { writeRunSummary } from "./sync-cache.ts";
import { invalidateSync, type SyncConnection } from "./sync-queries.ts";
import { parseStreamEvent, RECONNECT_MS } from "./stream-event.ts";

export const RUNS_EVENTS_URL = runsEventsRoute.path;

/**
 * Opens the runs stream (`GET /api/runs/events`) and writes each run it sends into the Query cache, so every sync
 * screen shows the live state of the queued and running runs. When a run ends, the jobs, runs and notices ask
 * again. While the stream is down the sync queries poll (`useSyncPollInterval`, through `SyncConnectionContext`);
 * once it is open they stop. A stream opened again after a drop starts with the full state, and what ended
 * meanwhile is asked for again. After an HTTP error the browser gives up: it is opened again after `RECONNECT_MS`.
 */
export function useRunsEvents(): SyncConnection {
  const queryClient = useQueryClient();
  const [connection, setConnection] = useState<SyncConnection>(() => (typeof EventSource === "undefined" ? "down" : "connecting"));

  useEffect(() => {
    if (typeof EventSource === "undefined") return undefined;
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let opened = false;

    const onMessage = (message: Event) => {
      const event = parseStreamEvent(runsEventSchema, message);
      if (event === undefined) return;
      writeRunSummary(queryClient, event.run);
      if (event.type === "run.ended") void invalidateSync(queryClient);
    };

    const connect = () => {
      retry = undefined;
      const current = new EventSource(RUNS_EVENTS_URL);
      source = current;
      current.addEventListener("open", () => {
        setConnection("open");
        // Runs may have ended while the stream was down; the full state only lists the active ones.
        if (opened) void invalidateSync(queryClient);
        opened = true;
      });
      current.addEventListener("error", () => {
        setConnection("down");
        if (current.readyState !== EventSource.CLOSED || retry !== undefined) return;
        current.close();
        retry = setTimeout(connect, RECONNECT_MS);
      });
      current.addEventListener("run.state", onMessage);
      current.addEventListener("run.ended", onMessage);
    };

    connect();
    return () => {
      clearTimeout(retry);
      source?.close();
    };
  }, [queryClient]);

  return connection;
}
