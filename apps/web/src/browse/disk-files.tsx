import type { DiskDetail, FileListingPage } from "@notlost/contracts";
import { Alert, Breadcrumbs, Button, Card, EmptyState, Pagination } from "@notlost/design-system";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { DiskAsleepCard, errorCode } from "../disks/index.ts";
import { useSnapshots } from "../snapshots/index.ts";
import { PageError, PageLoading } from "../ui/index.ts";
import { pathCrumbs } from "./browse-labels.ts";
import { LockedCard, BrowseSessionAlert, RunInProgressAlert, SessionEndedCard, SnapshotViewStrip } from "./browse-notices.tsx";
import { browseSearch, useBrowseLocation, useFileListing, type BrowseLocation } from "./browse-queries.ts";
import { FilesTable } from "./files-table.tsx";
import { ViewMenu } from "./view-menu.tsx";

/** The codes a snapshot view answers when the snapshot itself can't be opened: Back to live is the way on. */
const snapshotErrorTitles: Partial<Record<string, string>> = {
  "host-error": "Couldn't open the snapshot",
  "snapshot-not-found": "The snapshot is gone",
};

const pageSummary = (listing: FileListingPage) =>
  `${listing.total.toLocaleString("en-GB")} ${listing.total === 1 ? "entry" : "entries"} · Page ${listing.page} of ${listing.pageCount}`;

/** What the Files card shows for a listing: the table and its pages, or why there is none. */
function ListingBody({
  diskId,
  location,
  listing,
  loadingPage,
  go,
}: {
  readonly diskId: string;
  readonly location: BrowseLocation;
  readonly listing: FileListingPage;
  readonly loadingPage: boolean;
  readonly go: (next: BrowseLocation) => void;
}) {
  if (listing.notInSnapshot)
    return (
      <EmptyState
        icon="search-x"
        title="Not in this snapshot"
        description={`The dataset this folder is in has no snapshot named ${location.snapshot ?? ""}.`}
        action={<Button onClick={() => go({ ...location, snapshot: undefined, page: 1 })}>Back to live</Button>}
      />
    );
  if (listing.total === 0) return <EmptyState icon="folder-open" title="This folder is empty" description="It has no files or folders." />;
  return (
    <>
      <FilesTable diskId={diskId} location={location} entries={listing.entries} />
      <div className="px-4 py-3">
        <Pagination
          aria-label="File pages"
          summary={pageSummary(listing)}
          hasPrevious={listing.page > 1}
          hasNext={listing.page < listing.pageCount}
          loading={loadingPage}
          onPrevious={() => go({ ...location, page: listing.page - 1 })}
          onNext={() => go({ ...location, page: listing.page + 1 })}
        />
      </div>
    </>
  );
}

/** `/disks/:diskId/files`: browse the pool live or inside one snapshot, and download single files. */
export function DiskFiles({ disk }: { readonly disk: DiskDetail }) {
  const { location, go } = useBrowseLocation();
  const { pathname } = useLocation();
  const power = disk.state.power;
  const awake = power === "awake";
  const [ended, setEnded] = useState(false);
  // Once the disk sleeps, waking it is a new start: it lists again without Browse again.
  if (ended && !awake) setEnded(false);

  const listing = useFileListing(disk.id, location, awake && !ended);
  const snapshots = useSnapshots(disk.id, awake);
  const code = listing.isError ? errorCode(listing.error) : undefined;

  // A listing refused because the disk was asleep or waking is asked again once the disk is awake.
  const previousPower = useRef(power);
  const refetch = listing.refetch;
  const refusedAsleep = code === "asleep" || code === "waking";
  useEffect(() => {
    if (previousPower.current !== power && awake && refusedAsleep) void refetch();
    previousPower.current = power;
  }, [power, awake, refusedAsleep, refetch]);

  if (power === "waking" || code === "waking") return <PageLoading label="Waking the disk…" />;
  if (!awake || code === "asleep") return <DiskAsleepCard disk={disk} what="browse its files" />;
  if (code === "locked") return <LockedCard />;
  if (ended || code === "session-ended")
    return (
      <SessionEndedCard
        onBrowseAgain={() => {
          if (ended) setEnded(false);
          else void refetch();
        }}
      />
    );

  const backToLive = () => go({ ...location, snapshot: undefined, page: 1 });
  const viewed = location.snapshot === undefined ? undefined : snapshots.data?.snapshots.find((item) => item.name === location.snapshot);
  const snapshotErrorTitle = location.snapshot === undefined || code === undefined ? undefined : snapshotErrorTitles[code];
  const data = listing.data;

  let inside: ReactNode = null;
  let below: ReactNode = null;
  if (listing.isPending) below = <PageLoading label="Loading files…" />;
  else if (snapshotErrorTitle !== undefined)
    below = (
      <Alert
        tone="danger"
        title={snapshotErrorTitle}
        action={
          <Button variant="secondary" size="sm" onClick={backToLive}>
            Back to live
          </Button>
        }
      >
        {listing.error?.message}
      </Alert>
    );
  else if (data === undefined)
    below = <PageError title="Couldn't load the files" error={listing.error} onRetry={() => void listing.refetch()} />;
  else inside = <ListingBody diskId={disk.id} location={location} listing={data} loadingPage={listing.isPlaceholderData} go={go} />;

  const crumbs = [
    { label: disk.poolName ?? "Pool root", path: "" },
    ...pathCrumbs(location.path).map((crumb) => ({ label: crumb.name, path: crumb.path })),
  ].map((crumb) => {
    const target = { snapshot: location.snapshot, path: crumb.path, page: 1 };
    return { label: crumb.label, href: `${pathname}${browseSearch(target)}`, onClick: () => go(target) };
  });

  return (
    <div className="flex flex-col gap-4">
      <RunInProgressAlert diskId={disk.id} />
      <BrowseSessionAlert disk={disk} onEnded={() => setEnded(true)} />
      {location.snapshot !== undefined && <SnapshotViewStrip name={location.snapshot} snapshot={viewed} onBackToLive={backToLive} />}
      {data?.truncated === true && (
        <Alert tone="warning" title="Over the listing limit">
          This folder has more than 50,000 entries: the first 50,000 are shown, unsorted, in the order the disk gave them.
        </Alert>
      )}
      <Card
        title="Files"
        actions={
          <ViewMenu
            snapshot={location.snapshot}
            snapshots={snapshots.data?.snapshots}
            snapshotsFailed={snapshots.isError}
            onChange={(snapshot) => go({ ...location, snapshot, page: 1 })}
          />
        }
        padding="none"
      >
        <div className="border-b border-solid border-border-subtle px-4 py-3">
          <Breadcrumbs items={crumbs} />
        </div>
        {inside}
      </Card>
      {below}
    </div>
  );
}
