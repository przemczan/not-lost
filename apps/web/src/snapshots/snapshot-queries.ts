import {
  createSnapshotRoute,
  getRetentionRoute,
  listSnapshotsRoute,
  previewRetentionRoute,
  previewSnapshotRemovalRoute,
  protectSnapshotsRoute,
  removeSnapshotsRoute,
  saveRetentionRoute,
  unprotectSnapshotsRoute,
  type CreateSnapshotBody,
  type RetentionPolicy,
  type SaveRetentionBody,
  type SnapshotNamesBody,
} from "@notlost/contracts";
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { fetchJson, sendJsonFor } from "../fetch-json.ts";

// ---------------------------------------------------------------------------------------------------------------
// Keys and URLs
// ---------------------------------------------------------------------------------------------------------------

export const snapshotsQueryKey = (diskId: string) => ["snapshots", diskId] as const;
export const retentionQueryKey = (diskId: string) => ["retention", diskId] as const;
export const retentionPreviewQueryKey = (diskId: string, policy: RetentionPolicy) => ["retention-preview", diskId, policy] as const;

/** A route path with the disk's id in place of `:diskId`. */
const pathOf = (route: { readonly path: string }, diskId: string) => route.path.replace(":diskId", encodeURIComponent(diskId));

/** Protect and Unprotect: the writes that answer a result per snapshot from the snapshots page itself. */
export type SnapshotAction = "protect" | "unprotect";

const actionRoutes = { protect: protectSnapshotsRoute, unprotect: unprotectSnapshotsRoute } as const;

// ---------------------------------------------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------------------------------------------

/** The disk's snapshots, newest first. Only asked while the disk is awake: opening the page never wakes it. */
export function useSnapshots(diskId: string, enabled: boolean) {
  return useQuery({
    queryKey: snapshotsQueryKey(diskId),
    queryFn: () => fetchJson(listSnapshotsRoute.response, pathOf(listSnapshotsRoute, diskId)),
    enabled,
  });
}

/** The disk's retention: stored by NotLost, so it loads while the disk is asleep too. */
export function useRetention(diskId: string) {
  return useQuery({
    queryKey: retentionQueryKey(diskId),
    queryFn: () => fetchJson(getRetentionRoute.response, pathOf(getRetentionRoute, diskId)),
  });
}

/** What the next prune would remove under `policy`; a POST that changes nothing, so it is read as a query. */
export function useRetentionPreview(diskId: string, policy: RetentionPolicy | null) {
  return useQuery({
    queryKey: retentionPreviewQueryKey(diskId, policy ?? { days: 0, weeks: 0, months: 0 }),
    queryFn: () => sendJsonFor(previewRetentionRoute.response, "POST", pathOf(previewRetentionRoute, diskId), policy),
    enabled: policy !== null,
    placeholderData: keepPreviousData,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------------------------

function invalidateSnapshots(queryClient: QueryClient, diskId: string): Promise<void> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: snapshotsQueryKey(diskId) }),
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

/** The dry run of a removal; it changes nothing. */
export function usePreviewRemoval(diskId: string) {
  return useMutation({
    mutationFn: (names: string[]) =>
      sendJsonFor(previewSnapshotRemovalRoute.response, "POST", pathOf(previewSnapshotRemovalRoute, diskId), {
        names,
      } satisfies SnapshotNamesBody),
  });
}

export function useRemoveSnapshots(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (names: string[]) =>
      sendJsonFor(removeSnapshotsRoute.response, "POST", pathOf(removeSnapshotsRoute, diskId), { names } satisfies SnapshotNamesBody),
    onSettled: () => invalidateSnapshots(queryClient, diskId),
  });
}

export interface SnapshotActionInput {
  action: SnapshotAction;
  names: string[];
}

export function useSnapshotAction(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ action, names }: SnapshotActionInput) => {
      const route = actionRoutes[action];
      return sendJsonFor(route.response, "POST", pathOf(route, diskId), { names } satisfies SnapshotNamesBody);
    },
    onSettled: () => invalidateSnapshots(queryClient, diskId),
  });
}

export function useSaveRetention(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: SaveRetentionBody) => sendJsonFor(saveRetentionRoute.response, "PUT", pathOf(saveRetentionRoute, diskId), body),
    onSuccess: (policy) => {
      queryClient.setQueryData<RetentionPolicy>(retentionQueryKey(diskId), policy);
      return queryClient.invalidateQueries({ queryKey: ["retention-preview", diskId] });
    },
  });
}
