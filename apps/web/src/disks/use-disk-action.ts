import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, sendJson, type WriteMethod } from "../fetch-json.ts";
import { disksQueryKey, poolsQueryKey } from "./disk-queries.ts";

/** What a failed write says: the server's message when it sent one. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof TypeError) return "The server is not answering.";
  return error instanceof Error ? error.message : "Something went wrong.";
}

export function errorCode(error: unknown): string | undefined {
  return error instanceof ApiError ? error.body?.code : undefined;
}

export interface DiskActionRequest {
  method?: WriteMethod;
  url: string;
  body?: unknown;
}

/** A write to the disk or pool API; afterwards every disk and pool query asks again. */
export function useDiskWrite<Input = void>(build: (input: Input) => DiskActionRequest) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: Input) => {
      const request = build(input);
      await sendJson(request.method ?? "POST", request.url, request.body);
    },
    onSettled: () =>
      Promise.all([queryClient.invalidateQueries({ queryKey: disksQueryKey }), queryClient.invalidateQueries({ queryKey: poolsQueryKey })]),
  });
}

/** What a sleep or an export asks before it goes on: ending a browse session, or stopping a scrub. */
export type WriteAsk = "browse-open" | "scrub-running";

/** What the asks the person agreed to add to the write's body. */
export interface AskFlags {
  endBrowsing?: true;
  stopScrub?: true;
}

const flagOf = { "browse-open": "endBrowsing", "scrub-running": "stopScrub" } as const satisfies Record<WriteAsk, keyof AskFlags>;

const isAsk = (code: string | undefined): code is WriteAsk => code === "browse-open" || code === "scrub-running";

/**
 * A sleep or an export that asks first while browsing or scrubbing: `known` are the asks the page already knows of
 * (a browse lease, a scrub running). The server's refusal `browse-open` or `scrub-running` asks too, so an ask the
 * page didn't know of still comes up; each agreed ask is sent again as its flag. `onDone` follows a write that went
 * through, such as the wake of Close and wake.
 */
export function useAskingWrite(build: (flags: AskFlags) => DiskActionRequest, known: readonly WriteAsk[], onDone?: () => void) {
  const write = useDiskWrite(build);
  const [ask, setAsk] = useState<WriteAsk | null>(null);
  const [flags, setFlags] = useState<AskFlags>({});

  const close = () => {
    setAsk(null);
    setFlags({});
  };

  const send = (next: AskFlags) => {
    const pending = known.find((code) => next[flagOf[code]] !== true);
    if (pending !== undefined) {
      setFlags(next);
      setAsk(pending);
      return;
    }
    write.mutate(next, {
      onSuccess: () => {
        close();
        onDone?.();
      },
      onError: (error) => {
        const code = errorCode(error);
        if (isAsk(code) && next[flagOf[code]] !== true) {
          // The ask takes over: the refusal is its question, not a failure to show once it is cancelled.
          write.reset();
          setFlags(next);
          setAsk(code);
        } else close();
      },
    });
  };

  return {
    write,
    /** The ask open now, or null. */
    ask,
    start: () => send({}),
    confirm: () => {
      if (ask !== null) send({ ...flags, [flagOf[ask]]: true });
    },
    cancel: close,
  };
}

export type AskingWrite = ReturnType<typeof useAskingWrite>;
