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

export const snapshotsQueryKey = (diskId: string, dataset: string | null) => ["snapshots", diskId, dataset] as const;
export const datasetsQueryKey = (diskId: string) => ["datasets", diskId] as const;
export const retentionQueryKey = (diskId: string) => ["retention", diskId] as const;
export const retentionPreviewQueryKey = (diskId: string, body: PreviewRetentionBody | null) => ["retention-preview", diskId, body] as const;

/** A route path with the disk's id in place of `:diskId`. */
const pathOf = (route: { readonly path: string }, diskId: string) => route.path.replace(":diskId", encodeURIComponent(diskId));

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
export function useSnapshots(diskId: string, dataset: string | null, enabled: boolean) {
  const query = dataset === null ? "" : `?${new URLSearchParams({ dataset }).toString()}`;
  return useQuery({
    queryKey: snapshotsQueryKey(diskId, dataset),
    queryFn: () => fetchJson(listSnapshotsRoute.response, `${pathOf(listSnapshotsRoute, diskId)}${query}`),
    enabled,
  });
}

/** The pool's datasets, parents before children, for the scope pickers. Only asked while the disk is awake. */
export function useDatasets(diskId: string, enabled: boolean) {
  return useQuery({
    queryKey: datasetsQueryKey(diskId),
    queryFn: () => fetchJson(listDatasetsRoute.response, pathOf(listDatasetsRoute, diskId)),
    enabled,
  });
}

/** The disk's policy and the datasets' own: stored by NotLost, so it loads while the disk is asleep too. */
export function useRetention(diskId: string) {
  return useQuery({
    queryKey: retentionQueryKey(diskId),
    queryFn: () => fetchJson(getRetentionRoute.response, pathOf(getRetentionRoute, diskId)),
  });
}

/**
 * What the next prune would remove if the disk's policy (without `dataset`) or a dataset's own were `policy`, null
 * being the parent's; a POST that changes nothing, so it is read as a query. Not asked while `body` is null. No
 * previous answer stands in while a new one loads: the dialog confirms a removal by this list and its count.
 */
export function useRetentionPreview(diskId: string, body: PreviewRetentionBody | null) {
  return useQuery({
    queryKey: retentionPreviewQueryKey(diskId, body),
    queryFn: () => sendJsonFor(previewRetentionRoute.response, "POST", pathOf(previewRetentionRoute, diskId), body),
    enabled: body !== null,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------------------------

function invalidateSnapshots(queryClient: QueryClient, diskId: string): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ["snapshots", diskId] }),
    queryClient.invalidateQueries({ queryKey: datasetsQueryKey(diskId) }),
    queryClient.invalidateQueries({ queryKey: ["retention-preview", diskId] }),
  ]).then(() => undefined);
}

export function useTakeSnapshot(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateSnapshotBody) => sendJsonFor(createSnapshotRoute.response, "POST", pathOf(createSnapshotRoute, diskId), body),
    onSuccess: () => invalidateSnapshots(queryClient, diskId),
  });
}

/** The dry run of a removal in a scope; it changes nothing, so it needs no `confirmOther`. */
export function usePreviewRemoval(diskId: string) {
  return useMutation({
    mutationFn: (body: SnapshotNamesBody) =>
      sendJsonFor(previewSnapshotRemovalRoute.response, "POST", pathOf(previewSnapshotRemovalRoute, diskId), body),
  });
}

export function useRemoveSnapshots(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SnapshotNamesBody) => sendJsonFor(removeSnapshotsRoute.response, "POST", pathOf(removeSnapshotsRoute, diskId), body),
    onSettled: () => invalidateSnapshots(queryClient, diskId),
  });
}

export interface SnapshotActionInput extends SnapshotNamesBody {
  action: SnapshotAction;
}

export function useSnapshotAction(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ action, ...body }: SnapshotActionInput) => {
      const route = actionRoutes[action];
      return sendJsonFor(route.response, "POST", pathOf(route, diskId), body satisfies SnapshotNamesBody);
    },
    onSettled: () => invalidateSnapshots(queryClient, diskId),
  });
}

/** A saved policy changes where each dataset's retention comes from and what the next prune removes. */
function afterRetentionSaved(queryClient: QueryClient, diskId: string, settings: RetentionSettings): Promise<void> {
  queryClient.setQueryData<RetentionSettings>(retentionQueryKey(diskId), settings);
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: datasetsQueryKey(diskId) }),
    queryClient.invalidateQueries({ queryKey: ["retention-preview", diskId] }),
  ]).then(() => undefined);
}

/** The disk's policy: the root dataset's, and that of every dataset without one of its own above it. */
export function useSaveRetention(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveRetentionBody) => sendJsonFor(saveRetentionRoute.response, "PUT", pathOf(saveRetentionRoute, diskId), body),
    onSuccess: (settings) => afterRetentionSaved(queryClient, diskId, settings),
  });
}

/** A dataset's own policy, or `policy: null` to use its parent's again. */
export function useSaveDatasetRetention(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveDatasetRetentionBody) =>
      sendJsonFor(saveDatasetRetentionRoute.response, "PUT", pathOf(saveDatasetRetentionRoute, diskId), body),
    onSuccess: (settings) => afterRetentionSaved(queryClient, diskId, settings),
  });
}
