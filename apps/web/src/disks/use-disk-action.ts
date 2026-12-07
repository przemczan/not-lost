import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, sendJson, type WriteMethod } from "../fetch-json.ts";
import { disksQueryKey } from "./disk-queries.ts";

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

/** A write to the disk API; afterwards every disk query asks again. */
export function useDiskWrite<Input = void>(build: (input: Input) => DiskActionRequest) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: Input) => {
      const request = build(input);
      await sendJson(request.method ?? "POST", request.url, request.body);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: disksQueryKey }),
  });
}
