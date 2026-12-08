import {
  addPreparedDiskRoute,
  attachMirrorDiskRoute,
  diskPreparationSchema,
  getMirrorDiskRoute,
  markMirrorDiskLostRoute,
  replaceMirrorDiskRoute,
  startMirrorDiskRoute,
  wipeDiskRoute,
  type AddPreparedDiskBody,
  type AttachMirrorDiskBody,
  type DiskPreparation,
  type MirrorDiskChange,
  type MirrorDiskMode,
  type ReplaceMirrorDiskBody,
  type WipeDiskBody,
} from "@notlost/contracts";
import { useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { fetchJson, sendJson, sendJsonFor } from "../requests.ts";
import { disksQueryKey, poolQueryKey, poolsQueryKey, poolStatusQueryKey } from "../../disks/index.ts";
import { writePreparation } from "../../disks/prepare/index.ts";

/** How often the flow is read again while the host works on it: Attach, Replace or Add disk running. */
const WORKING_POLL_MS = 2_000;

/** Which flow: its mode, and on a Replace the side that leaves. */
export interface MirrorDiskFlow {
  readonly poolId: string;
  readonly mode: MirrorDiskMode;
  /** Replace only: the side that leaves, by vdev GUID. */
  readonly member: string | null;
}

export const mirrorDiskQueryKey = ({ poolId, mode, member }: MirrorDiskFlow, busId: string | null) =>
  ["pools", poolId, "mirror", mode, member, busId] as const;

/** A route of a Pool's mirror disk flow: `/api/pools/p1/mirror/attach`. */
const poolPath = (route: { readonly path: string }, poolId: string) => route.path.replace(":poolId", encodeURIComponent(poolId));

/** A route of one disk's preparation, which Wipe and Add disk use as Prepare does. */
const preparationPath = (route: { readonly path: string }, busId: string) => route.path.replace(":busId", encodeURIComponent(busId));

function mirrorUrl({ poolId, mode, member }: MirrorDiskFlow, busId: string | null): string {
  const params = new URLSearchParams({ mode });
  if (member !== null) params.set("member", member);
  if (busId !== null) params.set("busId", busId);
  return `${poolPath(getMirrorDiskRoute, poolId)}?${params.toString()}`;
}

/** Whether the host works on the flow now: Attach or Replace, or the new disk's Add disk. */
const isWorking = (change: MirrorDiskChange | undefined) =>
  change?.activity?.status === "running" ||
  change?.preparation?.addition?.status === "running" ||
  change?.preparation?.addition?.status === "found";

/** Writes a change the server answered, under the address it is shown at. */
function writeChange(queryClient: QueryClient, flow: MirrorDiskFlow, busId: string | null, change: MirrorDiskChange): void {
  queryClient.setQueryData<MirrorDiskChange>(mirrorDiskQueryKey(flow, busId), change);
}

/** The Pool and its status changed: a mirror disk was attached or replaced, or a side marked lost. */
function invalidatePool(queryClient: QueryClient, poolId: string) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: poolQueryKey(poolId), exact: true }),
    queryClient.invalidateQueries({ queryKey: poolStatusQueryKey(poolId) }),
    queryClient.invalidateQueries({ queryKey: poolsQueryKey, exact: true }),
    queryClient.invalidateQueries({ queryKey: disksQueryKey }),
  ]);
}

/** Starts the flow, which takes the `hand` lease so the Pool stays imported while the disk is picked and wiped. */
export function useStartMirrorDisk(flow: MirrorDiskFlow) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      sendJsonFor(startMirrorDiskRoute.response, "POST", poolPath(startMirrorDiskRoute, flow.poolId), {
        mode: flow.mode,
        ...(flow.member === null ? {} : { member: flow.member }),
      }),
    onSuccess: (change) => writeChange(queryClient, flow, null, change),
  });
}

/** The flow as the server reads it from the host, with the disk picked in the address; read again while the host works. */
export function useMirrorDiskQuery(flow: MirrorDiskFlow, busId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: mirrorDiskQueryKey(flow, busId),
    queryFn: () => fetchJson(getMirrorDiskRoute.response, mirrorUrl(flow, busId)),
    enabled,
    refetchInterval: (query) => (isWorking(query.state.data) ? WORKING_POLL_MS : false),
  });
}

/** Leaves the flow and gives the `hand` lease back. */
export function useLeaveMirrorDisk(poolId: string) {
  return useMutation({ mutationFn: () => sendJson("DELETE", poolPath(startMirrorDiskRoute, poolId)) });
}

/** Wipe, as Prepare's: afterwards the flow is read again, as it goes on to Attach. */
export function useWipeMirrorDisk(flow: MirrorDiskFlow, busId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: WipeDiskBody) => sendJsonFor(diskPreparationSchema, "POST", preparationPath(wipeDiskRoute, busId), body),
    onSuccess: (preparation) => writePreparation(queryClient, preparation),
    onSettled: () => queryClient.invalidateQueries({ queryKey: mirrorDiskQueryKey(flow, busId) }),
  });
}

/** Attach (add) or Replace (replace): answers the change at Add disk, now kept without the disk in the address. */
function useMirrorWrite<Body>(flow: MirrorDiskFlow, route: { readonly path: string }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: Body) => sendJsonFor(attachMirrorDiskRoute.response, "POST", poolPath(route, flow.poolId), body),
    onSuccess: (change) => writeChange(queryClient, flow, null, change),
    onError: () => queryClient.invalidateQueries({ queryKey: ["pools", flow.poolId, "mirror"] }),
    onSettled: () => invalidatePool(queryClient, flow.poolId),
  });
}

export const useAttachMirrorDisk = (flow: MirrorDiskFlow) => useMirrorWrite<AttachMirrorDiskBody>(flow, attachMirrorDiskRoute);

export const useReplaceMirrorDisk = (flow: MirrorDiskFlow) => useMirrorWrite<ReplaceMirrorDiskBody>(flow, replaceMirrorDiskRoute);

/** Add disk, as Prepare's: its answer is the new disk's preparation, shown in the flow until it is read again. */
export function useAddMirrorDisk(flow: MirrorDiskFlow, busId: string) {
  const queryClient = useQueryClient();
  const key = mirrorDiskQueryKey(flow, null);
  return useMutation({
    mutationFn: (body: AddPreparedDiskBody) =>
      sendJsonFor(addPreparedDiskRoute.response, "POST", preparationPath(addPreparedDiskRoute, busId), body),
    onSuccess: (preparation: DiskPreparation) => {
      writePreparation(queryClient, preparation);
      queryClient.setQueryData<MirrorDiskChange>(key, (change) => change && { ...change, preparation });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });
}

/** "<pool>'s other disk is lost": the member on no Disk becomes missing, so it can be replaced. */
export function useMarkMirrorDiskLost(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (vdevGuid: string) =>
      sendJson(
        "POST",
        markMirrorDiskLostRoute.path.replace(":poolId", encodeURIComponent(poolId)).replace(":vdevGuid", encodeURIComponent(vdevGuid)),
      ),
    onSettled: () => invalidatePool(queryClient, poolId),
  });
}
