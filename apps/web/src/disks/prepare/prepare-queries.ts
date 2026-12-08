import {
  addPreparedDiskRoute,
  backToPartitionsRoute,
  createPoolsRoute,
  destroyPreparedPoolRoute,
  diskPreparationSchema,
  getPreparationRoute,
  listPreparationCandidatesRoute,
  wipeDiskRoute,
  writePartitionsRoute,
  type AddPreparedDiskBody,
  type CreatePoolsBody,
  type DestroyPreparedPoolBody,
  type DiskPreparation,
  type WipeDiskBody,
  type WritePartitionsBody,
} from "@notlost/contracts";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { fetchJson, sendJsonFor } from "../requests.ts";
import { usbDisksQueryKey, usePollInterval } from "../disk-queries.ts";

export const preparationCandidatesQueryKey = ["disk-preparations", "candidates"] as const;
export const preparationQueryKey = (busId: string) => ["disk-preparations", "disk", busId] as const;

/** A route of one disk's preparation: `/api/disk-preparations/2-1/wipe`. */
const preparationPath = (route: { readonly path: string }, busId: string) => route.path.replace(":busId", encodeURIComponent(busId));

export function usePreparationCandidatesQuery(enabled: boolean) {
  return useQuery({
    queryKey: preparationCandidatesQueryKey,
    queryFn: () => fetchJson(listPreparationCandidatesRoute.response, listPreparationCandidatesRoute.path),
    enabled,
  });
}

/** Whether the host is working on the preparation now: a step running, or its Add disk. */
const isWorking = (preparation: DiskPreparation | undefined) =>
  preparation?.activity?.status === "running" || preparation?.addition?.status === "running";

/**
 * One disk's preparation, read from the host. The stream's `disk.preparation` events keep it up to date; while the
 * stream is down it polls, but only while the host works on it, as each read reads the disk's layout.
 */
export function usePreparationQuery(busId: string) {
  const refetchInterval = usePollInterval();
  return useQuery({
    queryKey: preparationQueryKey(busId),
    queryFn: () => fetchJson(diskPreparationSchema, preparationPath(getPreparationRoute, busId)),
    refetchInterval: (query) => (isWorking(query.state.data) ? refetchInterval : false),
  });
}

/** Writes a preparation the server answered or pushed. */
export function writePreparation(queryClient: QueryClient, preparation: DiskPreparation): void {
  queryClient.setQueryData<DiskPreparation>(preparationQueryKey(preparation.busId), preparation);
}

/**
 * A step's write: it answers the whole preparation, which replaces the one shown. Settled either way, the preparation
 * is read again, as a step that failed part way changed the disk too; the candidates and the USB disks are stale.
 */
function usePreparationWrite<Body>(busId: string, route: { readonly path: string }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Body) => sendJsonFor(diskPreparationSchema, "POST", preparationPath(route, busId), body),
    onSuccess: (preparation) => writePreparation(queryClient, preparation),
    onError: () => queryClient.invalidateQueries({ queryKey: preparationQueryKey(busId) }),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: preparationCandidatesQueryKey }),
        queryClient.invalidateQueries({ queryKey: usbDisksQueryKey }),
      ]),
  });
}

export const useWipeDisk = (busId: string) => usePreparationWrite<WipeDiskBody>(busId, wipeDiskRoute);

export const useWritePartitions = (busId: string) => usePreparationWrite<WritePartitionsBody>(busId, writePartitionsRoute);

/** Back on Pools after Whole disk: Partitions again, as nothing was written. */
export const useBackToPartitions = (busId: string) => usePreparationWrite<Record<string, never>>(busId, backToPartitionsRoute);

export const useCreatePools = (busId: string) => usePreparationWrite<CreatePoolsBody>(busId, createPoolsRoute);

export const useDestroyPreparedPool = (busId: string) => usePreparationWrite<DestroyPreparedPoolBody>(busId, destroyPreparedPoolRoute);

/** Add disk at the end: 202, its progress is the preparation's `addition`; the Disk comes on the stream once added. */
export const useAddPreparedDisk = (busId: string) => usePreparationWrite<AddPreparedDiskBody>(busId, addPreparedDiskRoute);
