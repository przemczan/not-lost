import type { PoolDetail } from "@notlost/contracts";
import { Button, Icon, IconButton, Menu, PageHeader, Tabs, type MenuItem } from "@notlost/design-system";
import { useQueryClient } from "@tanstack/react-query";
import { Fragment, useEffect, useId, useRef } from "react";
import { Link, Outlet, useLocation, useOutletContext, useParams } from "react-router";
import { AskDialog, poolStatusQueryKey } from "../disks/index.ts";
import { usePageBreadcrumbs } from "../frame/index.ts";
import { diskPath } from "../sync/index.ts";
import { PageError, PageLoading } from "../ui/index.ts";
import { isPoolImported, poolPath, poolPlace } from "./pool-labels.ts";
import { usePoolQuery } from "./pool-queries.ts";
import { PoolStateBadge } from "./pool-state-badge.tsx";
import { usePoolActions, type PoolActions } from "./use-pool-actions.ts";

/** The Pool's link tabs; a later screen adds its tab here and its route under `pools/:poolId`. */
export const POOL_TABS: readonly { value: string; label: string; path: string }[] = [
  { value: "overview", label: "Overview", path: "" },
  { value: "datasets", label: "Datasets", path: "/datasets" },
  { value: "zvols", label: "Zvols", path: "/zvols" },
  { value: "jobs", label: "Sync jobs", path: "/jobs" },
  { value: "snapshots", label: "Snapshots", path: "/snapshots" },
  { value: "files", label: "Files", path: "/files" },
  { value: "settings", label: "Settings", path: "/settings" },
];

function currentTab(pathname: string, base: string): string {
  const rest = pathname.slice(base.length).replace(/\/+$/, "");
  return POOL_TABS.find((tab) => tab.path !== "" && rest === tab.path)?.value ?? "overview";
}

export interface PoolOutlet {
  pool: PoolDetail;
  actions: PoolActions;
}

/** What the tabs of a Pool read: the Pool, kept live by the disk event stream, and the header's actions. */
export function usePool(): PoolOutlet {
  return useOutletContext<PoolOutlet>();
}

/** "Single · Whole disk on Backup A", each Disk a link. */
function PoolPlaceLine({ pool }: { readonly pool: PoolDetail }) {
  const place = poolPlace(pool);
  return (
    <span>
      {place.layout}
      {place.disks.length > 0 && ` · ${place.words} `}
      {place.disks.map((disk, index) => (
        <Fragment key={disk.id}>
          {index > 0 && " and "}
          <Link to={diskPath(disk.id)} className="text-fg-1 underline">
            {disk.label}
          </Link>
        </Fragment>
      ))}
    </span>
  );
}

/**
 * Wake pool or Sleep pool, and the menu with Export pool and Start scrub. Open read-only, Export pool is Close (export)
 * and Start scrub is hidden, as nothing is written to the Pool (devices 0012).
 */
function PoolHeaderActions({ pool, actions }: { readonly pool: PoolDetail; readonly actions: PoolActions }) {
  const reasonId = useId();
  const imported = isPoolImported(pool.state);
  const items: MenuItem[] = [
    {
      label: actions.readOnly ? "Close (export)" : "Export pool",
      disabled: !imported || actions.runActive || actions.resilvering,
      onSelect: actions.exportPool.start,
    },
    ...(actions.readOnly
      ? []
      : [
          {
            label: "Start scrub",
            disabled: !imported || pool.scan !== null,
            onSelect: () => actions.scrub.mutate("start"),
          },
        ]),
  ];
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        {imported ? (
          <Button
            disabled={actions.sleepReason !== null}
            loading={actions.sleepPool.write.isPending && actions.sleepPool.ask === null}
            onClick={actions.sleepPool.start}
            aria-describedby={actions.sleepReason === null ? undefined : reasonId}
          >
            Sleep pool
          </Button>
        ) : (
          <Button loading={actions.wake.isPending} disabled={actions.wakeBlocked} onClick={() => actions.wake.mutate()}>
            Wake pool
          </Button>
        )}
        <Menu trigger={<IconButton icon={<Icon name="more-horizontal" />} label={`More actions for ${pool.name}`} />} items={items} />
      </div>
      {imported && actions.sleepReason !== null && (
        <p id={reasonId} className="m-0 type-caption text-fg-3">
          {actions.sleepReason}
        </p>
      )}
      <AskDialog action={actions.sleepPool} verb="sleep" outcome="puts the pool to sleep" whose="this pool's" />
      <AskDialog
        action={actions.exportPool}
        verb={actions.readOnly ? "close" : "export"}
        outcome={actions.readOnly ? "closes the pool" : "exports the pool"}
        whose="this pool's"
      />
    </div>
  );
}

/** Asks for the Pool's status again when its state or its scan starts or ends: the status is read only then. */
function useStatusFollowsPool(pool: PoolDetail | undefined): void {
  const queryClient = useQueryClient();
  const poolId = pool?.id;
  // Only a change of these asks again; the progress of a scan comes with the Pool itself.
  const key = pool === undefined ? null : `${pool.state}:${pool.scan?.kind ?? "none"}`;
  const first = useRef(true);
  useEffect(() => {
    if (key === null || poolId === undefined) return;
    // The status query reads it the first time by itself.
    if (first.current) {
      first.current = false;
      return;
    }
    void queryClient.invalidateQueries({ queryKey: poolStatusQueryKey(poolId) });
  }, [key, poolId, queryClient]);
}

function PoolPage({ pool }: { readonly pool: PoolDetail }) {
  const location = useLocation();
  const actions = usePoolActions(pool);
  const base = poolPath(pool.id);
  return (
    <>
      <PageHeader
        title={<span className="type-mono">{pool.name}</span>}
        meta={<PoolStateBadge pool={pool} />}
        description={<PoolPlaceLine pool={pool} />}
        actions={<PoolHeaderActions pool={pool} actions={actions} />}
      >
        <Tabs
          aria-label="Pool sections"
          value={currentTab(location.pathname, base)}
          tabs={POOL_TABS.map((tab) => ({ value: tab.value, label: tab.label, href: `${base}${tab.path}` }))}
          renderLink={({ href, ...rest }) => <Link to={href} {...rest} />}
        />
      </PageHeader>
      <Outlet context={{ pool, actions } satisfies PoolOutlet} />
    </>
  );
}

/** `/pools/:poolId`: the header and tabs of one Pool, and the tab below. */
export function PoolLayout() {
  const { poolId = "" } = useParams();
  const query = usePoolQuery(poolId);
  const pool = query.data;
  const disk = pool?.members.find((member) => member.diskId !== null);
  usePageBreadcrumbs(
    pool === undefined
      ? null
      : [
          { label: "Disks", to: "/disks" },
          ...(disk?.diskId === null || disk === undefined ? [] : [{ label: disk.diskLabel ?? disk.diskId, to: diskPath(disk.diskId) }]),
          { label: pool.name },
        ],
  );
  useStatusFollowsPool(pool);

  if (pool !== undefined) return <PoolPage pool={pool} />;
  return (
    <>
      <PageHeader title="Pool" />
      {query.isPending && <PageLoading label="Loading pool…" />}
      {query.isError && <PageError title="Couldn't load the pool" error={query.error} onRetry={() => void query.refetch()} />}
    </>
  );
}
