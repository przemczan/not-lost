import { endBrowseSessionRoute, listFilesRoute } from "@notlost/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { poolQueryKey } from "../disks/index.ts";
import { fetchJson, sendJson } from "../fetch-json.ts";

/**
 * Where the browser is: the scope (a dataset's full name, or the whole pool), the view (a snapshot's name, or live),
 * the folder and the page. The URL holds it.
 */
export interface BrowseLocation {
  /** The dataset browsed, by its full ZFS name; undefined is the whole pool. */
  readonly dataset: string | undefined;
  readonly snapshot: string | undefined;
  /** Relative to the scope's root; `""` is the root. */
  readonly path: string;
  readonly page: number;
}

/** The root of a scope, live: where switching to it opens (browse 0006). */
export const scopeRoot = (dataset: string | undefined): BrowseLocation => ({ dataset, snapshot: undefined, path: "", page: 1 });

/** The search part of a Files address: `?dataset=&snapshot=&path=&page=`, leaving out what is the default. */
export function browseSearch({ dataset, snapshot, path, page }: BrowseLocation): string {
  const params = new URLSearchParams();
  if (dataset !== undefined) params.set("dataset", dataset);
  if (snapshot !== undefined) params.set("snapshot", snapshot);
  if (path !== "") params.set("path", path);
  if (page > 1) params.set("page", String(page));
  const search = params.toString();
  return search === "" ? "" : `?${search}`;
}

/** The location the address holds, and a way to go to another one (a new history entry, so Back works). */
export function useBrowseLocation(): { location: BrowseLocation; go: (next: BrowseLocation) => void } {
  const [search, setSearch] = useSearchParams();
  const pageNumber = Number(search.get("page"));
  const location: BrowseLocation = {
    dataset: search.get("dataset") || undefined,
    snapshot: search.get("snapshot") || undefined,
    path: search.get("path") ?? "",
    page: Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : 1,
  };
  return { location, go: (next) => setSearch(browseSearch(next)) };
}

export const filesQueryKey = (poolId: string) => ["files", poolId] as const;
const listingQueryKey = (poolId: string, { dataset, snapshot, path, page }: BrowseLocation) =>
  [...filesQueryKey(poolId), dataset ?? "", snapshot ?? "", path, page] as const;

const poolPath = (route: { readonly path: string }, poolId: string) => route.path.replace(":poolId", encodeURIComponent(poolId));

export function listingUrl(poolId: string, { dataset, snapshot, path, page }: BrowseLocation): string {
  const params = new URLSearchParams();
  if (dataset !== undefined) params.set("dataset", dataset);
  if (snapshot !== undefined) params.set("snapshot", snapshot);
  params.set("path", path);
  params.set("page", String(page));
  return `${poolPath(listFilesRoute, poolId)}?${params.toString()}`;
}

/**
 * One page of a folder. Every request keeps the browse session open, so it is only asked while the pool is imported
 * and the session wasn't ended here. Another page of the same folder keeps the page shown until it arrives.
 */
export function useFileListing(poolId: string, location: BrowseLocation, enabled: boolean) {
  const key = listingQueryKey(poolId, location);
  const sameFolder = (other: readonly unknown[]) => other[2] === key[2] && other[3] === key[3] && other[4] === key[4];
  return useQuery({
    queryKey: key,
    queryFn: () => fetchJson(listFilesRoute.response, listingUrl(poolId, location)),
    enabled,
    placeholderData: (previous, previousQuery) =>
      previousQuery !== undefined && sameFolder(previousQuery.queryKey) ? previous : undefined,
  });
}

/** End browsing: the server lets the lease go, and the listings asked so far are forgotten. */
export function useEndBrowsing(poolId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => sendJson("DELETE", poolPath(endBrowseSessionRoute, poolId)),
    onSuccess: () => queryClient.removeQueries({ queryKey: filesQueryKey(poolId) }),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["disks"] }),
        queryClient.invalidateQueries({ queryKey: poolQueryKey(poolId) }),
      ]),
  });
}
