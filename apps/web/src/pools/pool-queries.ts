import {
  destroyPoolRoute,
  getPoolRoute,
  getPoolStatusRoute,
  type DestroyPoolBody,
  type OpenReadOnlyBody,
  type PoolSummary,
} from "@notlost/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { fetchJson, sendJsonFor } from "../fetch-json.ts";
import { disksQueryKey, poolQueryKey, poolsQueryKey, poolStatusQueryKey, poolUrl, useDiskWrite, usePollInterval } from "../disks/index.ts";
import { runsQueryKey } from "../sync/index.ts";
import { isPoolImported } from "./pool-labels.ts";

/** How often the page asks for an imported Pool's status again, as often as the server reads it (devices 0007). */
const STATUS_POLL_SCAN_MS = 10_000;
const STATUS_POLL_IDLE_MS = 60_000;

/** The Pool: kept live by the disk event stream, which carries each Disk's Pools; it polls while the stream is down. */
export function usePoolQuery(poolId: string) {
  const refetchInterval = usePollInterval();
  return useQuery({
    queryKey: poolQueryKey(poolId),
    queryFn: () => fetchJson(getPoolRoute.response, poolUrl(poolId)),
    refetchInterval,
  });
}

/**
 * The Pool's status as the host reads it; null while it isn't imported, as reading it never wakes a Disk. The event
 * stream carries only a scan's progress, so the errors and repairs are asked for again while the Pool is imported.
 */
export function usePoolStatusQuery(pool: PoolSummary) {
  const refetchInterval = !isPoolImported(pool.state) ? false : pool.scan === null ? STATUS_POLL_IDLE_MS : STATUS_POLL_SCAN_MS;
  return useQuery({
    queryKey: poolStatusQueryKey(pool.id),
    queryFn: () => fetchJson(getPoolStatusRoute.response, poolUrl(pool.id, "/status")),
    refetchInterval,
  });
}

/**
 * Destroy pool (devices 0011): answers the Disks NotLost forgot with it. Afterwards the Disks, the Pool list and the
 * runs are asked for again, as the runs of the Pool keep only its name; the Pool's own queries are left to the page,
 * which drops them once it has left the Pool (asking for them again would only answer 404).
 */
export function useDestroyPool(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: DestroyPoolBody) => sendJsonFor(destroyPoolRoute.response, "POST", poolUrl(poolId, "/destroy"), body),
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: disksQueryKey }),
        queryClient.invalidateQueries({ queryKey: poolsQueryKey, exact: true }),
        queryClient.invalidateQueries({ queryKey: runsQueryKey }),
      ]),
  });
}

/**
 * Open read-only (devices 0012): imports the stale side of a Mirror read-only. Afterwards every disk and pool query
 * asks again, as Import anyway's does.
 */
export function useOpenReadOnly(poolId: string) {
  return useDiskWrite(() => ({ url: poolUrl(poolId, "/open-read-only"), body: { confirmed: true } satisfies OpenReadOnlyBody }));
}
