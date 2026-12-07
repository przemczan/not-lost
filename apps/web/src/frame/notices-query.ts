import { noticeSummaryRoute } from "@notlost/contracts";
import { fetchJson } from "../fetch-json.ts";

/** Everything the app caches about notices; invalidate it when a run's notice is marked seen or a run ends. */
export const noticesQueryKey = ["notices"] as const;

export const noticeSummaryQueryKey = [...noticesQueryKey, "summary"] as const;

export function fetchNoticeSummary() {
  return fetchJson(noticeSummaryRoute.response, noticeSummaryRoute.path);
}
