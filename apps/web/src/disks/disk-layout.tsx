import type { DiskDetail } from "@notlost/contracts";
import { PageHeader, Tabs } from "@notlost/design-system";
import { Link, Outlet, useLocation, useOutletContext, useParams } from "react-router";
import { MISSING_VALUE, PageError, PageLoading } from "../ui/index.ts";
import { useDiskQuery } from "./disk-queries.ts";
import { DiskStateBadge } from "./disk-state-badge.tsx";
import { formatSize } from "./format-bytes.ts";

const TABS = [
  { value: "overview", label: "Overview", path: "" },
  { value: "settings", label: "Settings", path: "/settings" },
] as const;

function currentTab(pathname: string, base: string): string {
  const rest = pathname.slice(base.length).replace(/\/+$/, "");
  return TABS.find((tab) => tab.path !== "" && rest === tab.path)?.value ?? "overview";
}

/** "WD Elements 2TB · 2 TB": the Disk's model and size; its Pools have their own page. */
function diskDescription(disk: DiskDetail): string {
  return `${disk.model ?? MISSING_VALUE} · ${disk.sizeBytes === null ? MISSING_VALUE : formatSize(disk.sizeBytes)}`;
}

/** What the tabs of a disk read: the disk, kept live by the event stream. */
export function useDisk(): DiskDetail {
  return useOutletContext<DiskDetail>();
}

/** `/disks/:diskId`: the header and the Overview and Settings tabs of one disk, and the tab below. */
export function DiskLayout() {
  const { diskId = "" } = useParams();
  const location = useLocation();
  const disk = useDiskQuery(diskId);
  const base = `/disks/${encodeURIComponent(diskId)}`;
  const data = disk.data;

  return (
    <>
      <PageHeader
        title={data?.label ?? "Disk"}
        {...(data === undefined ? {} : { meta: <DiskStateBadge state={data.state} /> })}
        description={data === undefined ? undefined : diskDescription(data)}
      >
        <Tabs
          aria-label="Disk sections"
          value={currentTab(location.pathname, base)}
          tabs={TABS.map((tab) => ({ value: tab.value, label: tab.label, href: `${base}${tab.path}` }))}
          renderLink={({ href, ...rest }) => <Link to={href} {...rest} />}
        />
      </PageHeader>
      {disk.isPending && <PageLoading label="Loading disk…" />}
      {/* A failed refetch keeps the disk it has: the event stream or the polling brings it up to date again. */}
      {disk.isError && data === undefined && (
        <PageError title="Couldn't load the disk" error={disk.error} onRetry={() => void disk.refetch()} />
      )}
      {data !== undefined && <Outlet context={data} />}
    </>
  );
}
