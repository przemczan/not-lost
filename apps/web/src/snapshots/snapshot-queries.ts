import {
  createSnapshotRoute,
  getRetentionRoute,
  listDatasetsRoute,
  listSnapshotsRoute,
  previewRetentionRoute,
  previewSnapshotRemovalRoute,
  protectSnapshotsRoute,
  removeSnapshotsRoute,
  saveDatasetRetentionRoute,
  saveRetentionRoute,
  unprotectSnapshotsRoute,
  type CreateSnapshotBody,
  type PreviewRetentionBody,
  type RetentionSettings,
  type SaveDatasetRetentionBody,
  type SaveRetentionBody,
  type SnapshotNamesBody,
} from "@notlost/contracts";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { fetchJson, sendJsonFor } from "../fetch-json.ts";

// ---------------------------------------------------------------------------------------------------------------
// Keys and URLs
// ---------------------------------------------------------------------------------------------------------------

export const snapshotsQueryKey = (poolId: string, dataset: string | null) => ["snapshots", poolId, dataset] as const;
export const datasetsQueryKey = (poolId: string) => ["datasets", poolId] as const;
export const retentionQueryKey = (poolId: string) => ["retention", poolId] as const;
export const retentionPreviewQueryKey = (poolId: string, body: PreviewRetentionBody | null) => ["retention-preview", poolId, body] as const;

/** A route path with the Pool's id in place of `:poolId`. */
const pathOf = (route: { readonly path: string }, poolId: string) => route.path.replace(":poolId", encodeURIComponent(poolId));

/** Protect and Unprotect: the writes that answer a result per snapshot from the snapshots page itself. */
export type SnapshotAction = "protect" | "unprotect";

const actionRoutes = { protect: protectSnapshotsRoute, unprotect: unprotectSnapshotsRoute } as const;

// ---------------------------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------------------------

/**
 * The snapshots of a scope, newest first: the whole disk when `dataset` is null, else that dataset's own. Only asked
 * while the disk is awake: opening the page never wakes it.
 */
export function useSnapshots(poolId: string, dataset: string | null, enabled: boolean) {
  const query = dataset === null ? "" : `?${new URLSearchParams({ dataset }).toString()}`;
  return useQuery({
    queryKey: snapshotsQueryKey(poolId, dataset),
    queryFn: () => fetchJson(listSnapshotsRoute.response, `${pathOf(listSnapshotsRoute, poolId)}${query}`),
    enabled,
  });
}

/** The pool's datasets, parents before children, for the scope pickers. Only asked while the disk is awake. */
export function useDatasets(poolId: string, enabled: boolean) {
  return useQuery({
    queryKey: datasetsQueryKey(poolId),
    queryFn: () => fetchJson(listDatasetsRoute.response, pathOf(listDatasetsRoute, poolId)),
    enabled,
  });
}

/**
 * The Pool's policy and the datasets' own: stored by NotLost, so it loads while the disk is asleep too. Not asked
 * for a Disk without a Pool (null).
 */
export function useRetention(poolId: string | null) {
  return useQuery({
    queryKey: retentionQueryKey(poolId ?? ""),
    queryFn: () => fetchJson(getRetentionRoute.response, pathOf(getRetentionRoute, poolId ?? "")),
    enabled: poolId !== null,
  });
}

/**
 * What the next prune would remove if the disk's policy (without `dataset`) or a dataset's own were `policy`, null
 * being the parent's; a POST that changes nothing, so it is read as a query. Not asked while `body` is null. No
 * previous answer stands in while a new one loads: the dialog confirms a removal by this list and its count.
 */
export function useRetentionPreview(poolId: string, body: PreviewRetentionBody | null) {
  return useQuery({
    queryKey: retentionPreviewQueryKey(poolId, body),
    queryFn: () => sendJsonFor(previewRetentionRoute.response, "POST", pathOf(previewRetentionRoute, poolId), body),
    enabled: body !== null,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------------------------

function invalidateSnapshots(queryClient: QueryClient, poolId: string): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["snapshots", poolId] }),
    queryClient.invalidateQueries({ queryKey: datasetsQueryKey(poolId) }),
    queryClient.invalidateQueries({ queryKey: ["retention-preview", poolId] }),
  ]).then(() => undefined);
}

export function useTakeSnapshot(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateSnapshotBody) => sendJsonFor(createSnapshotRoute.response, "POST", pathOf(createSnapshotRoute, poolId), body),
    onSuccess: () => invalidateSnapshots(queryClient, poolId),
  });
}

/** The dry run of a removal in a scope; it changes nothing, so it needs no `confirmOther`. */
export function usePreviewRemoval(poolId: string) {
  return useMutation({
    mutationFn: (body: SnapshotNamesBody) =>
      sendJsonFor(previewSnapshotRemovalRoute.response, "POST", pathOf(previewSnapshotRemovalRoute, poolId), body),
  });
}

export function useRemoveSnapshots(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SnapshotNamesBody) => sendJsonFor(removeSnapshotsRoute.response, "POST", pathOf(removeSnapshotsRoute, poolId), body),
    onSettled: () => invalidateSnapshots(queryClient, poolId),
  });
}

export interface SnapshotActionInput extends SnapshotNamesBody {
  action: SnapshotAction;
}

export function useSnapshotAction(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ action, ...body }: SnapshotActionInput) => {
      const route = actionRoutes[action];
      return sendJsonFor(route.response, "POST", pathOf(route, poolId), body satisfies SnapshotNamesBody);
    },
    onSettled: () => invalidateSnapshots(queryClient, poolId),
  });
}

/** A saved policy changes where each dataset's retention comes from and what the next prune removes. */
function afterRetentionSaved(queryClient: QueryClient, poolId: string, settings: RetentionSettings): Promise<void> {
  queryClient.setQueryData<RetentionSettings>(retentionQueryKey(poolId), settings);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: datasetsQueryKey(poolId) }),
    queryClient.invalidateQueries({ queryKey: ["retention-preview", poolId] }),
  ]).then(() => undefined);
}

/** The disk's policy: the root dataset's, and that of every dataset without one of its own above it. */
export function useSaveRetention(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveRetentionBody) => sendJsonFor(saveRetentionRoute.response, "PUT", pathOf(saveRetentionRoute, poolId), body),
    onSuccess: (settings) => afterRetentionSaved(queryClient, poolId, settings),
  });
}

/** A dataset's own policy, or `policy: null` to use its parent's again. */
export function useSaveDatasetRetention(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveDatasetRetentionBody) =>
      sendJsonFor(saveDatasetRetentionRoute.response, "PUT", pathOf(saveDatasetRetentionRoute, poolId), body),
    onSuccess: (settings) => afterRetentionSaved(queryClient, poolId, settings),
  });
}
