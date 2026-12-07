import { endBrowseSessionRoute, listFilesRoute } from "@notlost/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { fetchJson, sendJson } from "../fetch-json.ts";

/**
 * Where the browser is: the scope (a dataset's full name, or the whole disk), the view (a snapshot's name, or live),
 * the folder and the page. The URL holds it.
 */
export interface BrowseLocation {
  /** The dataset browsed, by its full ZFS name; undefined is the whole disk. */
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

export const filesQueryKey = (diskId: string) => ["files", diskId] as const;
const listingQueryKey = (diskId: string, { dataset, snapshot, path, page }: BrowseLocation) =>
  [...filesQueryKey(diskId), dataset ?? "", snapshot ?? "", path, page] as const;

const diskPath = (route: { readonly path: string }, diskId: string) => route.path.replace(":diskId", encodeURIComponent(diskId));

export function listingUrl(diskId: string, { dataset, snapshot, path, page }: BrowseLocation): string {
  const params = new URLSearchParams();
  if (dataset !== undefined) params.set("dataset", dataset);
  if (snapshot !== undefined) params.set("snapshot", snapshot);
  params.set("path", path);
  params.set("page", String(page));
  return `${diskPath(listFilesRoute, diskId)}?${params.toString()}`;
}

/**
 * One page of a folder. Every request keeps the browse session open, so it is only asked while the disk is awake
 * and the session wasn't ended here. Another page of the same folder keeps the page shown until it arrives.
 */
export function useFileListing(diskId: string, location: BrowseLocation, enabled: boolean) {
  const key = listingQueryKey(diskId, location);
  const sameFolder = (other: readonly unknown[]) => other[2] === key[2] && other[3] === key[3] && other[4] === key[4];
  return useQuery({
    queryKey: key,
    queryFn: () => fetchJson(listFilesRoute.response, listingUrl(diskId, location)),
    enabled,
    placeholderData: (previous, previousQuery) =>
      previousQuery !== undefined && sameFolder(previousQuery.queryKey) ? previous : undefined,
  });
}

/** End browsing: the server lets the lease go, and the listings asked so far are forgotten. */
export function useEndBrowsing(diskId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => sendJson("DELETE", diskPath(endBrowseSessionRoute, diskId)),
    onSuccess: () => queryClient.removeQueries({ queryKey: filesQueryKey(diskId) }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["disks"] }),
  });
}
