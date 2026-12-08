import { getPoolRoute, getPoolStatusRoute, type PoolSummary } from "@notlost/contracts";
import { useQuery } from "@tanstack/react-query";
import { fetchJson } from "../fetch-json.ts";
import { poolQueryKey, poolStatusQueryKey, poolUrl, usePollInterval } from "../disks/index.ts";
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
