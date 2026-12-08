import {
  createDatasetRoute,
  destroyDatasetRoute,
  getDatasetPropertiesRoute,
  renameDatasetRoute,
  setDatasetPropertiesRoute,
  type CreateDatasetBody,
  type DestroyDatasetBody,
  type RenameDatasetBody,
  type SetDatasetPropertiesBody,
} from "@notlost/contracts";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { poolQueryKey } from "../disks/index.ts";
import { fetchJson, sendJson, sendJsonFor } from "../fetch-json.ts";

/** A route path with the Pool's id in place of `:poolId`. */
export const pathOf = (route: { readonly path: string }, poolId: string) => route.path.replace(":poolId", encodeURIComponent(poolId));

/**
 * After a change the Pool's datasets are asked for again, and so is what depends on them: its snapshots and
 * retention (a rename moves the policies, a destroy deletes them) and the Pool's own space.
 */
export function afterChange(queryClient: QueryClient, poolId: string): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["datasets", poolId] }),
    queryClient.invalidateQueries({ queryKey: ["snapshots", poolId] }),
    queryClient.invalidateQueries({ queryKey: ["retention", poolId] }),
    queryClient.invalidateQueries({ queryKey: poolQueryKey(poolId) }),
  ]).then(() => undefined);
}

export function useCreateDataset(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateDatasetBody) => sendJson("POST", pathOf(createDatasetRoute, poolId), body),
    onSuccess: () => afterChange(queryClient, poolId),
  });
}

export function useRenameDataset(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: RenameDatasetBody) => sendJson("POST", pathOf(renameDatasetRoute, poolId), body),
    onSuccess: () => afterChange(queryClient, poolId),
  });
}

/** Settles the list whatever the answer: a destroy that failed part way may still have destroyed some of it. */
export function useDestroyDataset(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: DestroyDatasetBody) => sendJson("POST", pathOf(destroyDatasetRoute, poolId), body),
    onSettled: () => afterChange(queryClient, poolId),
  });
}

/** A Dataset's or Zvol's properties; every one of the Pool's is under `["dataset-properties", poolId]`. */
export const datasetPropertiesQueryKey = (poolId: string, dataset: string) => ["dataset-properties", poolId, dataset] as const;

/** The properties of a Dataset or Zvol by full name, with the algorithms offered and the jobs copying into it. */
export function useDatasetProperties(poolId: string, dataset: string) {
  return useQuery({
    queryKey: datasetPropertiesQueryKey(poolId, dataset),
    queryFn: () =>
      fetchJson(
        getDatasetPropertiesRoute.response,
        `${pathOf(getDatasetPropertiesRoute, poolId)}?${new URLSearchParams({ dataset }).toString()}`,
      ),
  });
}

/**
 * Sets the changed properties; the answer is them read again. The list (compression, quota, mountpoint, read-only)
 * and every properties query of the Pool are asked for again: the datasets below inherit the change.
 */
export function useSetDatasetProperties(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SetDatasetPropertiesBody) =>
      sendJsonFor(setDatasetPropertiesRoute.response, "POST", pathOf(setDatasetPropertiesRoute, poolId), body),
    onSuccess: async (answer, body) => {
      queryClient.setQueryData(datasetPropertiesQueryKey(poolId, body.dataset), answer);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["datasets", poolId] }),
        queryClient.invalidateQueries({ queryKey: ["dataset-properties", poolId] }),
      ]);
    },
  });
}
