import type { BrowseEntry, DatasetSummary, FileListingPage, PoolDetail } from "@notlost/contracts";
import { Alert, Breadcrumbs, Button, Card, EmptyState, Icon, Pagination } from "@notlost/design-system";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocation } from "react-router";
import { errorCode } from "../disks/index.ts";
import { isPoolImported, PoolNotImportedCard, type PoolActions } from "../pools/index.ts";
import { useDatasets, useSnapshots } from "../snapshots/index.ts";
import { PageError, PageLoading } from "../ui/index.ts";
import { childPath, datasetErrors, datasetLabel, pathCrumbs } from "./browse-labels.ts";
import {
  BrowseSessionAlert,
  DatasetErrorAlert,
  LockedCard,
  RunInProgressAlert,
  SessionEndedCard,
  SnapshotViewStrip,
} from "./browse-notices.tsx";
import { browseSearch, scopeRoot, useBrowseLocation, useFileListing, type BrowseLocation } from "./browse-queries.ts";
import { FilesTable } from "./files-table.tsx";
import { ScopePicker } from "./scope-picker.tsx";
import { ViewMenu } from "./view-menu.tsx";

/** The codes a snapshot view answers when the snapshot itself can't be opened: Back to live is the way on. */
const snapshotErrorTitles: Partial<Record<string, string>> = {
  "host-error": "Couldn't open the snapshot",
  "snapshot-not-found": "The snapshot is gone",
};

const pageSummary = (listing: FileListingPage) =>
  `${listing.total.toLocaleString("en-GB")} ${listing.total === 1 ? "entry" : "entries"} · Page ${listing.page} of ${listing.pageCount}`;

/**
 * The full name of the dataset a dataset folder of the whole pool is: the dataset mounted at that folder, else the
 * root dataset's name and the folder's path, as when mountpoints follow the names.
 */
function datasetAt(path: string, datasets: DatasetSummary[] | undefined, poolName: string): string {
  const root = datasets?.find((item) => item.path === "");
  const rootMount = root?.mountpoint?.replace(/\/$/, "");
  const mounted = rootMount === undefined ? undefined : datasets?.find((item) => item.mountpoint === `${rootMount}/${path}`);
  return mounted?.name ?? `${root?.name ?? poolName}/${path}`;
}

/** A dataset without the snapshot shown: the datasets below it that hold it, each opening at its path in the same view. */
function NotInSnapshot({
  location,
  listing,
  go,
}: {
  readonly location: BrowseLocation;
  readonly listing: FileListingPage;
  readonly go: (next: BrowseLocation) => void;
}) {
  const named = `The dataset this folder is in has no snapshot named ${location.snapshot ?? ""}.`;
  if (listing.inSnapshotBelow.length === 0)
    return (
      <EmptyState
        icon="search-x"
        title="Not in this snapshot"
        description={`${named} No dataset below it has this snapshot either.`}
        action={<Button onClick={() => go({ ...location, snapshot: undefined, page: 1 })}>Back to live</Button>}
      />
    );
  return (
    <EmptyState
      icon="search-x"
      title="Not in this snapshot"
      description={`${named} These datasets below it do:`}
      action={
        <div className="flex flex-wrap justify-center gap-2">
          {listing.inSnapshotBelow.map((item) => (
            <Button
              key={item.dataset}
              variant="secondary"
              iconLeft={<Icon name="folder" size={14} />}
              onClick={() => go({ ...location, path: item.path, page: 1 })}
            >
              {datasetLabel(item.dataset)}
            </Button>
          ))}
        </div>
      }
    />
  );
}

/** What the Files card shows for a listing: the table and its pages, or why there is none. */
function ListingBody({
  poolId,
  location,
  listing,
  loadingPage,
  go,
  onBrowseDataset,
}: {
  readonly poolId: string;
  readonly location: BrowseLocation;
  readonly listing: FileListingPage;
  readonly loadingPage: boolean;
  readonly go: (next: BrowseLocation) => void;
  readonly onBrowseDataset: ((entry: BrowseEntry) => void) | undefined;
}) {
  if (listing.notInSnapshot) return <NotInSnapshot location={location} listing={listing} go={go} />;
  if (listing.total === 0) return <EmptyState icon="folder-open" title="This folder is empty" description="It has no files or folders." />;
  return (
    <>
      <FilesTable poolId={poolId} location={location} entries={listing.entries} onBrowseDataset={onBrowseDataset} />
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

/**
 * `/pools/:poolId/files`: browse the whole pool or one dataset, live or inside one snapshot, and download single
 * files (browse 0006).
 */
export function PoolFiles({ pool, actions }: { readonly pool: PoolDetail; readonly actions: PoolActions }) {
  const { location, go } = useBrowseLocation();
  const { pathname } = useLocation();
  const imported = isPoolImported(pool.state);
  const [ended, setEnded] = useState(false);
  // Once the pool is exported, importing it is a new start: it lists again without Browse again.
  if (ended && !imported) setEnded(false);

  const listing = useFileListing(pool.id, location, imported && !ended);
  const snapshots = useSnapshots(pool.id, location.dataset ?? null, imported);
  const datasets = useDatasets(pool.id, imported);
  const code = listing.isError ? errorCode(listing.error) : undefined;

  // A listing refused because the pool wasn't imported is asked again once it is.
  const wasImported = useRef(imported);
  const refetch = listing.refetch;
  const refusedNotImported = code === "asleep" || code === "waking";
  useEffect(() => {
    if (!wasImported.current && imported && refusedNotImported) void refetch();
    wasImported.current = imported;
  }, [imported, refusedNotImported, refetch]);

  if (!imported || refusedNotImported) return <PoolNotImportedCard pool={pool} actions={actions} what="files" />;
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
  const datasetError = location.dataset === undefined || code === undefined ? undefined : datasetErrors[code];
  const data = listing.data;

  // In the whole pool, Browse dataset opens a dataset folder as its own scope: in the snapshot shown if the dataset
  // holds it, else live.
  const onBrowseDataset =
    location.dataset !== undefined
      ? undefined
      : (entry: BrowseEntry) => {
          const dataset = datasetAt(childPath(location.path, entry.name), datasets.data?.datasets, pool.name);
          go({ ...scopeRoot(dataset), snapshot: viewed?.datasets.includes(dataset) === true ? viewed.name : undefined });
        };

  let inside: ReactNode = null;
  let below: ReactNode = null;
  if (listing.isPending) below = <PageLoading label="Loading files…" />;
  else if (datasetError !== undefined)
    below = (
      <DatasetErrorAlert
        title={datasetError.title}
        message={datasetError.message(location.dataset ?? "")}
        onWholePool={() => go(scopeRoot(undefined))}
      />
    );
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
  else
    inside = (
      <ListingBody
        poolId={pool.id}
        location={location}
        listing={data}
        loadingPage={listing.isPlaceholderData}
        go={go}
        onBrowseDataset={onBrowseDataset}
      />
    );

  const rootLabel = location.dataset === undefined ? pool.name : datasetLabel(location.dataset);
  const crumbs = [
    { label: rootLabel, path: "" },
    ...pathCrumbs(location.path).map((crumb) => ({ label: crumb.name, path: crumb.path })),
  ].map((crumb) => {
    const target = { ...location, path: crumb.path, page: 1 };
    return { label: crumb.label, href: `${pathname}${browseSearch(target)}`, onClick: () => go(target) };
  });

  return (
    <div className="flex flex-col gap-4">
      <RunInProgressAlert pool={pool} />
      <BrowseSessionAlert pool={pool} onEnded={() => setEnded(true)} />
      {location.snapshot !== undefined && (
        <SnapshotViewStrip
          name={location.dataset === undefined ? location.snapshot : `${location.dataset}@${location.snapshot}`}
          snapshot={viewed}
          onBackToLive={backToLive}
        />
      )}
      {data?.truncated === true && (
        <Alert tone="warning" title="Over the listing limit">
          This folder has more than 50,000 entries: the first 50,000 are shown, unsorted, in the order the pool gave them.
        </Alert>
      )}
      <Card
        title="Files"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <ScopePicker dataset={location.dataset} datasets={datasets.data?.datasets} onChange={(dataset) => go(scopeRoot(dataset))} />
            <ViewMenu
              snapshot={location.snapshot}
              snapshots={snapshots.data?.snapshots}
              snapshotsFailed={snapshots.isError}
              onChange={(snapshot) => go({ ...location, snapshot, page: 1 })}
            />
          </div>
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
