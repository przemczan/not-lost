import {
  getPoolAdditionRoute,
  getPoolSpaceRoute,
  startPoolAdditionRoute,
  type PoolAddition,
  type StartPoolAdditionBody,
} from "@notlost/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { diskLayoutQueryKey, disksQueryKey, poolsQueryKey } from "../disk-queries.ts";
import { fetchJson, sendJsonFor } from "../requests.ts";

/** How often an Add is read again while the host works on it. */
const WORKING_POLL_MS = 2_000;

export const poolSpaceQueryKey = (diskId: string) => ["disks", diskId, "pool-space"] as const;
export const poolAdditionQueryKey = (additionId: string) => ["pool-additions", additionId] as const;

const diskRoute = (route: { readonly path: string }, diskId: string) => route.path.replace(":diskId", encodeURIComponent(diskId));

/** Whether the Add has ended, done or failed. */
export const isFinished = (addition: PoolAddition | undefined): boolean => addition?.step === "done" || addition?.step === "failed";

/**
 * The Disk's spaces for a new Pool. Each read wakes the Disk's power, so it is read once on each entry and again only
 * when asked (Check again, Try again), never on focus.
 */
export function usePoolSpaceQuery(diskId: string, enabled: boolean) {
  return useQuery({
    queryKey: poolSpaceQueryKey(diskId),
    queryFn: () => fetchJson(getPoolSpaceRoute.response, diskRoute(getPoolSpaceRoute, diskId)),
    enabled,
    staleTime: Infinity,
    // A read kept from an earlier visit may be old: the Disk's layout or its Pools' use changed since.
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
  });
}

/** An Add as stored, read again while the host works on it. */
export function usePoolAdditionQuery(additionId: string | null) {
  return useQuery({
    queryKey: poolAdditionQueryKey(additionId ?? ""),
    queryFn: () =>
      fetchJson(getPoolAdditionRoute.response, getPoolAdditionRoute.path.replace(":additionId", encodeURIComponent(additionId ?? ""))),
    enabled: additionId !== null,
    refetchInterval: (query) => (query.state.data === undefined || isFinished(query.state.data) ? false : WORKING_POLL_MS),
  });
}

/** Starts the Add: 202 with it at `exporting`, kept under its id so the page follows it. */
export function useStartPoolAddition(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: StartPoolAdditionBody) =>
      sendJsonFor(startPoolAdditionRoute.response, "POST", diskRoute(startPoolAdditionRoute, diskId), body),
    onSuccess: (addition) => queryClient.setQueryData<PoolAddition>(poolAdditionQueryKey(addition.id), addition),
  });
}

/** The Add ended: the Disk, its layout and the Pools changed, and its spaces are read again on the next visit. */
export function useInvalidateAfterAddition(diskId: string) {
  const queryClient = useQueryClient();
  return useCallback(() => {
    queryClient.removeQueries({ queryKey: poolSpaceQueryKey(diskId), exact: true });
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: disksQueryKey }),
      queryClient.invalidateQueries({ queryKey: poolsQueryKey }),
      queryClient.invalidateQueries({ queryKey: diskLayoutQueryKey(diskId) }),
    ]);
  }, [queryClient, diskId]);
}
