import { diskEventSchema } from "@notlost/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { forgetDisk, writeAddition, writeDisk, type DiskConnection } from "./disk-queries.ts";
import { writePreparation } from "./prepare/prepare-queries.ts";

export const DISK_EVENTS_URL = "/api/disks/events";

/** How long to wait before opening the stream again once the browser has given up on it. */
export const RECONNECT_MS = 10_000;

/**
 * Opens the disk event stream and writes what it sends into the Query cache, so every disk screen shows the
 * live state. While the stream is down the disk queries poll (`usePollInterval`); once it is open they stop.
 * The browser reconnects a dropped stream by itself, but not after an HTTP error or a response that isn't an
 * event stream: then the stream is opened again after `RECONNECT_MS`, and again until it opens.
 */
export function useDiskEvents(): DiskConnection {
  const queryClient = useQueryClient();
  const [connection, setConnection] = useState<DiskConnection>(() => (typeof EventSource === "undefined" ? "down" : "connecting"));

  useEffect(() => {
    if (typeof EventSource === "undefined") return undefined;
    let source: EventSource | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;

    const onMessage = (message: Event) => {
      if (!(message instanceof MessageEvent) || typeof message.data !== "string") return;
      let data: unknown;
      try {
        data = JSON.parse(message.data);
      } catch {
        return;
      }
      const parsed = diskEventSchema.safeParse(data);
      if (!parsed.success) return;
      const event = parsed.data;
      if (event.type === "disk.state") writeDisk(queryClient, event.disk);
      else if (event.type === "disk.removed") forgetDisk(queryClient, event.diskId);
      else if (event.type === "disk.addition") writeAddition(queryClient, event.addition);
      else writePreparation(queryClient, event.preparation);
    };

    const connect = () => {
      retry = undefined;
      const current = new EventSource(DISK_EVENTS_URL);
      source = current;
      current.addEventListener("open", () => setConnection("open"));
      current.addEventListener("error", () => {
        setConnection("down");
        if (current.readyState !== EventSource.CLOSED || retry !== undefined) return;
        current.close();
        retry = setTimeout(connect, RECONNECT_MS);
      });
      current.addEventListener("disk.state", onMessage);
      current.addEventListener("disk.removed", onMessage);
      current.addEventListener("disk.addition", onMessage);
      current.addEventListener("disk.preparation", onMessage);
    };

    connect();
    return () => {
      clearTimeout(retry);
      source?.close();
    };
  }, [queryClient]);

  return connection;
}
