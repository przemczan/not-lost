import type { IconName } from "@notlost/design-system";

export interface NavigationItem {
  id: string;
  label: string;
  path: string;
  icon: IconName;
}

export const navigation: readonly NavigationItem[] = [
  { id: "overview", label: "Overview", path: "/", icon: "layout-dashboard" },
  { id: "disks", label: "Disks", path: "/disks", icon: "hard-drive" },
  { id: "jobs", label: "Sync jobs", path: "/jobs", icon: "refresh-cw" },
  { id: "runs", label: "Run history", path: "/runs", icon: "activity" },
  { id: "audit", label: "Audit log", path: "/audit", icon: "scroll-text" },
];

/** The item whose section the address is in. */
export function itemForPath(pathname: string): NavigationItem | undefined {
  return navigation.find((item) => (item.path === "/" ? pathname === "/" : pathname === item.path || pathname.startsWith(`${item.path}/`)));
}
