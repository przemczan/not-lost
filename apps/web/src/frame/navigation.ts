import type { IconName } from "@notlost/design-system";

export interface NavigationItem {
  id: string;
  label: string;
  path: string;
  icon: IconName;
  /** Other sections that sit under this item, and keep it selected. */
  also?: readonly string[];
}

export const navigation: readonly NavigationItem[] = [
  { id: "overview", label: "Overview", path: "/", icon: "layout-dashboard" },
  // Pools have no sidebar entry: they are reached from their Disks, so Disks stays selected on them.
  { id: "disks", label: "Disks", path: "/disks", icon: "hard-drive", also: ["/pools"] },
  { id: "jobs", label: "Sync jobs", path: "/jobs", icon: "refresh-cw" },
  { id: "runs", label: "Run history", path: "/runs", icon: "activity" },
  { id: "audit", label: "Audit log", path: "/audit", icon: "scroll-text" },
];

/** The item whose section the address is in. */
export function itemForPath(pathname: string): NavigationItem | undefined {
  const under = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  return navigation.find((item) => (item.path === "/" ? pathname === "/" : under(item.path) || (item.also ?? []).some(under)));
}
