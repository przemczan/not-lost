import {
  diskDetailSchema,
  diskAdditionSchema,
  diskListSchema,
  getDiskLayoutRoute,
  listUsbDisksRoute,
  type DiskAddition,
  type DiskDetail,
  type DiskList,
  type PoolDetail,
  type PoolSummary,
} from "@notlost/contracts";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { createContext, use } from "react";
import { fetchJson } from "../fetch-json.ts";

export const disksQueryKey = ["disks"] as const;
export const diskQueryKey = (diskId: string) => ["disks", diskId] as const;
export const diskLayoutQueryKey = (diskId: string) => ["disks", diskId, "layout"] as const;
export const additionQueryKey = (additionId: string) => ["disk-additions", additionId] as const;
export const usbDisksQueryKey = ["usb-disks"] as const;
export const poolsQueryKey = ["pools"] as const;
export const poolQueryKey = (poolId: string) => ["pools", poolId] as const;
export const poolStatusQueryKey = (poolId: string) => ["pools", poolId, "status"] as const;

export const diskUrl = (diskId: string, action = "") => `/api/disks/${encodeURIComponent(diskId)}${action}`;

export const poolUrl = (poolId: string, action = "") => `/api/pools/${encodeURIComponent(poolId)}${action}`;

/** The Disk's Pool when it holds exactly one, whose tabs its old addresses and row menu lead to; null for none or several. */
export function onlyPoolOf<Pool>(disk: { readonly pools: readonly Pool[] }): Pool | null {
  const [first, ...others] = disk.pools;
  return first !== undefined && others.length === 0 ? first : null;
}

/** How often a query asks again while the live connection is down. */
export const POLL_MS = 5000;

export type DiskConnection = "connecting" | "open" | "down";

export const DiskConnectionContext = createContext<DiskConnection>("down");

/** The refetch interval of the disk queries: they poll only while the live connection is down. */
export function usePollInterval(): number | false {
  return use(DiskConnectionContext) === "down" ? POLL_MS : false;
}

export function useDisksQuery() {
  const refetchInterval = usePollInterval();
  return useQuery({
    queryKey: disksQueryKey,
    queryFn: () => fetchJson(diskListSchema, "/api/disks"),
    refetchInterval,
  });
}

export function useDiskQuery(diskId: string) {
  const refetchInterval = usePollInterval();
  return useQuery({
    queryKey: diskQueryKey(diskId),
    queryFn: () => fetchJson(diskDetailSchema, diskUrl(diskId)),
    refetchInterval,
  });
}

/**
 * The Disk's partitions and the Pool on each, asked for only while the Disk is awake: reading the layout spins the
 * disk up. `writeDisk` reads it again when the Disk wakes or its Pools change.
 */
export function useDiskLayoutQuery(diskId: string, awake: boolean) {
  return useQuery({
    queryKey: diskLayoutQueryKey(diskId),
    queryFn: () => fetchJson(getDiskLayoutRoute.response, diskUrl(diskId, "/layout")),
    enabled: awake,
  });
}

export function useAdditionQuery(additionId: string) {
  const refetchInterval = usePollInterval();
  return useQuery({
    queryKey: additionQueryKey(additionId),
    queryFn: () => fetchJson(diskAdditionSchema, `/api/disk-additions/${encodeURIComponent(additionId)}`),
    refetchInterval: (query) => (query.state.data?.status === "running" ? refetchInterval : false),
  });
}

export function useUsbDisksQuery() {
  return useQuery({
    queryKey: usbDisksQueryKey,
    queryFn: () => fetchJson(listUsbDisksRoute.response, listUsbDisksRoute.path),
  });
}

/** NotLost forgot the Disk, as its last Pool was destroyed (devices 0011): it leaves the lists, and so do its Pools. */
export function forgetDisk(queryClient: QueryClient, diskId: string): void {
  queryClient.removeQueries({ queryKey: diskQueryKey(diskId), exact: true });
  queryClient.removeQueries({ queryKey: diskLayoutQueryKey(diskId), exact: true });
  queryClient.setQueryData<DiskList>(disksQueryKey, (list) => list && { disks: list.disks.filter((item) => item.id !== diskId) });
  void queryClient.invalidateQueries({ queryKey: poolsQueryKey, exact: true });
  void queryClient.invalidateQueries({ queryKey: usbDisksQueryKey });
}

/** Writes a disk the server pushed into the list and the detail the screens read. */
export function writeDisk(queryClient: QueryClient, disk: DiskDetail): void {
  const previous = queryClient.getQueryData<DiskDetail>(diskQueryKey(disk.id));
  queryClient.setQueryData<DiskDetail>(diskQueryKey(disk.id), disk);
  if (previous !== undefined && layoutInputsChanged(previous, disk)) {
    void queryClient.invalidateQueries({ queryKey: diskLayoutQueryKey(disk.id), exact: true });
  }
  queryClient.setQueryData<DiskList>(disksQueryKey, (list) => {
    if (list === undefined) return list;
    const summary = { id: disk.id, label: disk.label, model: disk.model, poolName: disk.poolName, state: disk.state, pools: disk.pools };
    const known = list.disks.some((item) => item.id === disk.id);
    return { disks: known ? list.disks.map((item) => (item.id === disk.id ? summary : item)) : [...list.disks, summary] };
  });
  // Each Pool on the Disk comes with it, so a Pool page open now follows its state, leases and scan too.
  for (const pool of disk.pools) {
    const detail = queryClient.getQueryData<PoolDetail>(poolQueryKey(pool.id));
    if (detail === undefined) continue;
    queryClient.setQueryData<PoolDetail>(poolQueryKey(pool.id), { ...detail, ...pool });
    // The detail's own fields, such as why Destroy pool is refused, follow the state the server derives them from.
    if (detailInputsChanged(detail, pool)) void queryClient.invalidateQueries({ queryKey: poolQueryKey(pool.id), exact: true });
  }
}

const poolIds = (detail: DiskDetail): string => detail.pools.map((pool) => pool.id).join(" ");

/** Whether the Disk woke, or a Pool came onto it or left it, so its layout is read again. */
function layoutInputsChanged(previous: DiskDetail, disk: DiskDetail): boolean {
  const woke = previous.state.power !== "awake" && disk.state.power === "awake";
  return woke || poolIds(previous) !== poolIds(disk);
}

const runHolders = (summary: PoolSummary): number => summary.leases.filter((lease) => lease.kind === "run").length;

/** Whether the pushed Pool differs from the detail in what the server derives the detail's own fields from. */
function detailInputsChanged(detail: PoolSummary, pool: PoolSummary): boolean {
  return detail.state !== pool.state || (detail.readOnly === null) !== (pool.readOnly === null) || runHolders(detail) !== runHolders(pool);
}

export function writeAddition(queryClient: QueryClient, addition: DiskAddition): void {
  queryClient.setQueryData<DiskAddition>(additionQueryKey(addition.additionId), addition);
}

export function useInvalidateDisks(): () => Promise<void> {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: disksQueryKey });
}
