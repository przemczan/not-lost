import {
  createZvolRoute,
  destroyZvolRoute,
  resizeZvolRoute,
  type CreateZvolBody,
  type DestroyZvolBody,
  type ResizeZvolBody,
} from "@notlost/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { afterChange, pathOf } from "../datasets/index.ts";
import { sendJson } from "../fetch-json.ts";

// A Zvol is one of the Pool's datasets: each change asks for the Pool's dataset list again, and what depends on it.

export function useCreateZvol(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateZvolBody) => sendJson("POST", pathOf(createZvolRoute, poolId), body),
    onSuccess: () => afterChange(queryClient, poolId),
  });
}

export function useResizeZvol(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: ResizeZvolBody) => sendJson("POST", pathOf(resizeZvolRoute, poolId), body),
    onSuccess: () => afterChange(queryClient, poolId),
  });
}

/** Settles the list whatever the answer: a destroy that failed part way may still have destroyed some of it. */
export function useDestroyZvol(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: DestroyZvolBody) => sendJson("POST", pathOf(destroyZvolRoute, poolId), body),
    onSettled: () => afterChange(queryClient, poolId),
  });
}
