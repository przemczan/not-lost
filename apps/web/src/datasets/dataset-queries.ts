import {
  createDatasetRoute,
  destroyDatasetRoute,
  renameDatasetRoute,
  type CreateDatasetBody,
  type DestroyDatasetBody,
  type RenameDatasetBody,
} from "@notlost/contracts";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { poolQueryKey } from "../disks/index.ts";
import { sendJson } from "../fetch-json.ts";

/** A route path with the Pool's id in place of `:poolId`. */
const pathOf = (route: { readonly path: string }, poolId: string) => route.path.replace(":poolId", encodeURIComponent(poolId));

/**
 * After a change the Pool's datasets are asked for again, and so is what depends on them: its snapshots and
 * retention (a rename moves the policies, a destroy deletes them) and the Pool's own space.
 */
function afterChange(queryClient: QueryClient, poolId: string): Promise<void> {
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
