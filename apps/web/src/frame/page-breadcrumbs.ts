import { createContext, use, useEffect } from "react";

/** One crumb of the top bar: a screen inside the app, or the current page when it has no `to`. */
export interface PageCrumb {
  label: string;
  to?: string;
}

type SetCrumbs = (crumbs: readonly PageCrumb[] | null) => void;

export const PageBreadcrumbsContext = createContext<SetCrumbs>(() => undefined);

function isCrumb(value: unknown): value is PageCrumb {
  if (typeof value !== "object" || value === null || !("label" in value) || typeof value.label !== "string") return false;
  return !("to" in value) || typeof value.to === "string";
}

/** The trail back from the text the hook keys its effect on. */
function crumbsOf(key: string): PageCrumb[] {
  const value: unknown = JSON.parse(key);
  return Array.isArray(value) ? value.filter(isCrumb) : [];
}

/**
 * Gives the top bar a deeper trail than the section's name, such as "Disks / Backup A / tank", while the screen is
 * open; null, or leaving the screen, goes back to the section's name.
 */
export function usePageBreadcrumbs(crumbs: readonly PageCrumb[] | null): void {
  const set = use(PageBreadcrumbsContext);
  // The trail is set again only when it reads differently, not on each render's new array.
  const key = crumbs === null ? null : JSON.stringify(crumbs);
  useEffect(() => {
    set(key === null ? null : crumbsOf(key));
    return () => set(null);
  }, [key, set]);
}
