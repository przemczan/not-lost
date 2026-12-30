import type { ActionResult, DatasetSummary, PoolDetail, RetentionSettings, SnapshotSummary } from "@notlost/contracts";
import {
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  DataTable,
  Dialog,
  EmptyState,
  Icon,
  IconButton,
  SelectMenu,
  Tooltip,
  type DataTableColumn,
  type SelectMenuOption,
} from "@notlost/design-system";
import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { errorCode, errorMessage, formatSize } from "../disks/index.ts";
import { isPoolImported, PoolNotImportedCard, poolPath, ReadOnlyTooltip, type PoolActions } from "../pools/index.ts";
import { formatTime, MISSING_VALUE, PageError, PageLoading, RouterButtonLink } from "../ui/index.ts";
import { BreakableName } from "./breakable-name.tsx";
import { EditRetentionDialog, type RetentionTarget } from "./edit-retention-dialog.tsx";
import { RemoveSnapshotsDialog } from "./remove-snapshots-dialog.tsx";
import {
  datasetCount,
  datasetPath,
  formatRetention,
  isOther,
  isSelectable,
  kindLabels,
  retentionSourceText,
  snapshotCount,
  snapshotTitle,
  targetName,
} from "./snapshot-labels.ts";
import { useDatasets, useRetention, useSnapshotAction, useSnapshots, type SnapshotAction } from "./snapshot-queries.ts";
import { TakeSnapshotDialog } from "./take-snapshot-dialog.tsx";

export const USED_HINT = "As ZFS reports it: it changes when neighbouring snapshots are removed. Removing shows the real space freed.";

/** The Scope picker's value for the whole pool; a dataset's is its full name. */
const WHOLE_POOL = "";

const actionVerbs: Record<SnapshotAction, { verb: string; failed: string }> = {
  protect: { verb: "Protect", failed: "Couldn't protect" },
  unprotect: { verb: "Unprotect", failed: "Couldn't unprotect" },
};

/**
 * A Protect or Unprotect to send: the names in the scope it was asked in, and whether it was confirmed for Other
 * snapshots. The scope travels with it, so a Try again after the scope changed still acts on what was confirmed.
 */
interface ActionRequest {
  action: SnapshotAction;
  names: string[];
  /** The dataset scope, null for the whole pool. */
  dataset: string | null;
  confirmOther: boolean;
}

/** A Protect or Unprotect that failed: for some targets with ZFS's message, or as a whole. */
interface ActionFailure extends ActionRequest {
  results: ActionResult[] | null;
  message: string | null;
}

/** Pool › Files in that snapshot, in the same scope: the whole pool for a whole-pool row, else that dataset. */
const browsePath = (poolId: string, dataset: string | null, name: string) =>
  `${poolPath(poolId, "files")}?${new URLSearchParams({ ...(dataset === null ? {} : { dataset }), snapshot: name }).toString()}`;

type OpenDialog =
  | { kind: "take" }
  | { kind: "remove"; names: string[] }
  | { kind: "retention" }
  | { kind: "unprotect"; snapshot: SnapshotSummary }
  | { kind: "protect-other"; snapshots: SnapshotSummary[] };

/** The scope in the address: `?dataset=<full name>`, none for the whole pool. */
function useScope() {
  const [search, setSearch] = useSearchParams();
  const dataset = search.get("dataset");
  const setScope = (next: string | null) => setSearch(next === null ? {} : { dataset: next });
  return { dataset: dataset === null || dataset === "" ? null : dataset, setScope };
}

/** The second line of a dataset in the Scope picker: "41 snapshots · Own retention · Home backups". */
function scopeDescription(dataset: DatasetSummary): string {
  return [
    ...(dataset.type === "zvol" ? ["Volume"] : []),
    snapshotCount(dataset.snapshotCount),
    retentionSourceText(dataset.retention),
    ...dataset.jobs.map((job) => job.name),
  ].join(" · ");
}

/** The Snapshots card's subtitle: the retention of the scope. */
function retentionSummary(settings: RetentionSettings, scope: DatasetSummary | null): string {
  if (scope === null) {
    const own = settings.datasets.length;
    const others = own === 0 ? "" : ` · ${own === 1 ? "1 dataset has its own" : `${own} datasets have their own`}`;
    return `Pool retention: ${formatRetention(settings.disk)}${others}`;
  }
  const { source, from, policy } = scope.retention;
  const where = source === "own" ? "own retention" : source === "parent" && from !== null ? `from ${datasetPath(from)}` : "pool retention";
  return `Keeps ${formatRetention(policy)} · ${where}`;
}

function SnapshotCell({ snapshot }: { readonly snapshot: SnapshotSummary }) {
  return (
    <span className="flex flex-col">
      {snapshot.label !== null && <span className="type-label text-fg-1">{snapshot.label}</span>}
      <span className={snapshot.label === null ? "font-mono text-fg-1" : "type-caption font-mono text-fg-3"}>
        <BreakableName text={snapshot.name} />
      </span>
    </span>
  );
}

/** How many datasets hold the name, with a Tooltip listing them, shallowest first. */
function DatasetsCell({ snapshot }: { readonly snapshot: SnapshotSummary }) {
  const count = snapshot.datasets.length;
  return (
    <Tooltip
      side="left"
      content={
        <span className="flex flex-col">
          <span>Held by {datasetCount(count)}</span>
          {snapshot.datasets.map((dataset) => (
            <span key={dataset} className="font-mono">
              {dataset}
            </span>
          ))}
        </span>
      }
    >
      <Button variant="ghost" size="sm" aria-label={`${snapshot.name} is held by ${datasetCount(count)}`}>
        {count}
      </Button>
    </Tooltip>
  );
}

function StatusCell({ snapshot }: { readonly snapshot: SnapshotSummary }) {
  const badges = [
    snapshot.protection === "protected" && (
      <Badge key="protected" tone="info">
        Protected
      </Badge>
    ),
    // The list doesn't say on how many datasets the hold is, only that some lack it.
    snapshot.protection === "partly-protected" && (
      <Tooltip key="partly" content={`Protected on some of its ${datasetCount(snapshot.datasets.length)}, not all`}>
        <Badge tone="neutral">Partly protected</Badge>
      </Tooltip>
    ),
    snapshot.protection === "other-tag" && (
      <Badge key="other-tag" tone="warning">
        Another tag, can't release
      </Badge>
    ),
    snapshot.beingViewed && (
      <Badge key="viewed" tone="accent">
        Being viewed
      </Badge>
    ),
  ].filter(Boolean);
  if (badges.length === 0) return MISSING_VALUE;
  return <span className="inline-flex flex-wrap items-center gap-1.5">{badges}</span>;
}

function UsedHeader() {
  return (
    <span className="inline-flex items-center gap-1">
      Used
      <Tooltip content={USED_HINT} side="bottom">
        <IconButton label="About Used" size="xs" icon={<Icon name="info" size={14} />} />
      </Tooltip>
    </span>
  );
}

function FailureAlert({
  failure,
  onRetry,
  retrying,
}: {
  readonly failure: ActionFailure;
  readonly onRetry: () => void;
  readonly retrying: boolean;
}) {
  const { failed } = actionVerbs[failure.action];
  const lines = failure.results?.filter((result) => !result.ok) ?? [];
  return (
    <Alert
      tone="danger"
      title={`${failed} ${snapshotCount(failure.names.length)}`}
      action={
        <Button variant="secondary" size="sm" loading={retrying} onClick={onRetry}>
          Try again
        </Button>
      }
    >
      {failure.message ?? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {lines.map((result) => (
            <li key={targetName(result)}>
              <span className="font-mono">{targetName(result)}</span>: {result.message ?? "ZFS gave no reason."}
            </li>
          ))}
        </ul>
      )}
    </Alert>
  );
}

/** Protect of Other snapshots asks first: NotLost didn't make them, and the hold also stops the tool that did. */
function ProtectOtherDialog({
  snapshots,
  dataset,
  onConfirm,
  onClose,
}: {
  readonly snapshots: readonly SnapshotSummary[];
  readonly dataset: string | null;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
}) {
  const others = snapshots.filter(isOther);
  const [only] = snapshots;
  const single = snapshots.length === 1 && only !== undefined;
  const where = dataset === null ? "" : ` of ${datasetPath(dataset)}`;
  return (
    <Dialog
      title={single ? `Protect ${snapshotTitle(only)}?` : `Protect ${snapshotCount(snapshots.length)}?`}
      description={
        others.length === 1
          ? `NotLost didn't make this snapshot${where}. While it's protected, neither NotLost nor the tool that made it, such as sanoid, can remove it. Unprotect it to let them again.`
          : `NotLost didn't make these snapshots${where}. While they're protected, neither NotLost nor the tool that made them, such as sanoid, can remove them. Unprotect them to let them again.`
      }
      onClose={onClose}
      width={560}
      actions={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={onConfirm}>{single ? "Protect snapshot" : "Protect snapshots"}</Button>
        </>
      }
    >
      <ul aria-label="Snapshots NotLost didn't make" className="m-0 flex list-none flex-col gap-2 p-0">
        {others.flatMap((snapshot) =>
          snapshot.datasets.map((holder) => (
            <li key={`${holder}@${snapshot.name}`} className="flex flex-col">
              <span className="type-body font-mono wrap-break-word text-fg-1">
                <BreakableName text={`${holder}@${snapshot.name}`} />
              </span>
              <span className="type-caption text-fg-3">
                {kindLabels[snapshot.kind]} · {formatTime(snapshot.createdAt)}
              </span>
            </li>
          )),
        )}
      </ul>
    </Dialog>
  );
}

/**
 * `/pools/:poolId/snapshots?dataset=`: the snapshots of the whole pool, grouped by name, or of one dataset, and how many
 * each keeps (snapshots 0005, 0006). Each action acts on the scope.
 */
export function PoolSnapshots({ pool, actions }: { readonly pool: PoolDetail; readonly actions: PoolActions }) {
  const imported = isPoolImported(pool.state);
  const { dataset, setScope } = useScope();
  // The list and the datasets need the Pool imported; its retention is stored by NotLost, so it loads regardless.
  const snapshots = useSnapshots(pool.id, dataset, imported);
  const datasets = useDatasets(pool.id, imported);
  const retention = useRetention(pool.id);
  const act = useSnapshotAction(pool.id);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  // The selection, a failure and an open dialog belong to the scope they were made in. The scope also changes by
  // Back and Forward, not only through the picker, so they are reset whenever the address's scope changes.
  const [shownScope, setShownScope] = useState(dataset);
  if (shownScope !== dataset) {
    setShownScope(dataset);
    setChosen(new Set());
    setFailure(null);
    setDialog(null);
  }

  const rows = snapshots.data?.snapshots ?? [];
  const selectable = rows.filter(isSelectable).map((snapshot) => snapshot.name);
  // A snapshot that is gone, or can no longer be selected, drops out of the selection.
  const selected = selectable.filter((name) => chosen.has(name));
  const notImported = !imported || (snapshots.isError && errorCode(snapshots.error) === "asleep");
  const listed = !notImported && snapshots.data !== undefined;
  const scopeDataset = dataset === null ? null : (datasets.data?.datasets.find((item) => item.name === dataset) ?? null);
  const volume = scopeDataset?.type === "zvol";
  // Open read-only (devices 0012): nothing is taken, removed, protected or unprotected; Browse and retention stay.
  const readOnly = actions.readOnly;

  const close = () => setDialog(null);
  const unselect = (names: readonly string[]) => setChosen((current) => new Set([...current].filter((name) => !names.includes(name))));
  const toggle = (name: string, on: boolean) =>
    setChosen((current) => (on ? new Set([...current, name]) : new Set([...current].filter((item) => item !== name))));

  const run = (request: ActionRequest) => {
    const { action, names, dataset: scope, confirmOther } = request;
    setFailure(null);
    act.mutate(
      { action, names, ...(scope === null ? {} : { dataset: scope }), ...(confirmOther ? { confirmOther: true } : {}) },
      {
        onSuccess: ({ results }) => {
          const failedNames = [...new Set(results.filter((result) => !result.ok).map((result) => result.name))];
          unselect(names.filter((name) => !failedNames.includes(name)));
          if (failedNames.length > 0) setFailure({ ...request, names: failedNames, results, message: null });
        },
        onError: (error) => setFailure({ ...request, results: null, message: errorMessage(error) }),
      },
    );
  };
  /** Protect at once, or ask first when an Other snapshot is among them. */
  const protect = (targets: SnapshotSummary[]) => {
    if (targets.some(isOther)) setDialog({ kind: "protect-other", snapshots: targets });
    else run({ action: "protect", names: targets.map((snapshot) => snapshot.name), dataset, confirmOther: false });
  };
  const busyWith = (action: SnapshotAction, name: string) =>
    act.isPending && act.variables.action === action && act.variables.names.includes(name);

  const columns: DataTableColumn<SnapshotSummary>[] = [
    {
      key: "select",
      header: (
        <Checkbox
          aria-label="Select all snapshots"
          checked={selectable.length > 0 && selected.length === selectable.length}
          indeterminate={selected.length > 0 && selected.length < selectable.length}
          disabled={selectable.length === 0}
          onChange={(on) => setChosen(new Set(on ? selectable : []))}
        />
      ),
      width: 48,
      render: (snapshot) => (
        <Checkbox
          aria-label={`Select ${snapshot.name}`}
          checked={selected.includes(snapshot.name)}
          disabled={!isSelectable(snapshot)}
          onChange={(on) => toggle(snapshot.name, on)}
        />
      ),
    },
    // Other names such as `autosnap_2026-12-01_00:00:01_monthly` are long: they wrap rather than push the row's actions
    // out of the card.
    { key: "snapshot", header: "Snapshot", wrap: true, render: (snapshot) => <SnapshotCell snapshot={snapshot} /> },
    { key: "kind", header: "Kind", muted: true, render: (snapshot) => kindLabels[snapshot.kind] },
    ...(dataset === null
      ? [
          {
            key: "datasets",
            header: "Datasets",
            align: "right" as const,
            render: (snapshot: SnapshotSummary) => <DatasetsCell snapshot={snapshot} />,
          },
        ]
      : []),
    { key: "created", header: "Created", muted: true, render: (snapshot) => formatTime(snapshot.createdAt) },
    { key: "used", header: <UsedHeader />, align: "right", render: (snapshot) => formatSize(snapshot.usedBytes) },
    { key: "referenced", header: "Referenced", align: "right", render: (snapshot) => formatSize(snapshot.referencedBytes) },
    { key: "status", header: "Status", render: (snapshot) => <StatusCell snapshot={snapshot} /> },
    {
      key: "actions",
      header: <span className="sr-only">Actions</span>,
      align: "right",
      render: (snapshot) => (
        <span className="inline-flex items-center gap-1">
          {!volume && (
            <RouterButtonLink
              variant="secondary"
              size="sm"
              to={browsePath(pool.id, dataset, snapshot.name)}
              aria-label={`Browse ${snapshot.name}`}
            >
              Browse
            </RouterButtonLink>
          )}
          {snapshot.actions.includes("protect") && (
            <ReadOnlyTooltip readOnly={readOnly}>
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Protect ${snapshot.name}`}
                disabled={readOnly}
                loading={busyWith("protect", snapshot.name)}
                onClick={() => protect([snapshot])}
              >
                Protect
              </Button>
            </ReadOnlyTooltip>
          )}
          {snapshot.actions.includes("unprotect") && (
            <ReadOnlyTooltip readOnly={readOnly}>
              <Button
                variant="secondary"
                size="sm"
                aria-label={`Unprotect ${snapshot.name}`}
                disabled={readOnly}
                loading={busyWith("unprotect", snapshot.name)}
                onClick={() => setDialog({ kind: "unprotect", snapshot })}
              >
                Unprotect
              </Button>
            </ReadOnlyTooltip>
          )}
        </span>
      ),
    },
  ];

  const settings = retention.data;
  // A dataset's retention comes with the dataset list, which needs the Pool imported; the root dataset's is the Pool's.
  let summary: string;
  if (settings === undefined) summary = retention.isError ? "Retention couldn't be loaded" : "Loading retention…";
  else if (dataset === null || scopeDataset !== null) summary = retentionSummary(settings, scopeDataset);
  else if (notImported) summary = "Wake the pool to see this dataset's retention";
  else summary = datasets.isPending ? "Loading retention…" : "Retention couldn't be loaded";
  // The whole pool and the root dataset edit the Pool's policy; another dataset its own, once the list has it.
  let retentionTarget: RetentionTarget | null = null;
  if (dataset === null || scopeDataset?.path === "") retentionTarget = { kind: "pool" };
  else if (scopeDataset !== null) retentionTarget = { kind: "dataset", dataset: scopeDataset, datasets: datasets.data?.datasets ?? [] };
  const takeButton = (
    <ReadOnlyTooltip readOnly={readOnly}>
      <Button disabled={readOnly} onClick={() => setDialog({ kind: "take" })}>
        Take snapshot
      </Button>
    </ReadOnlyTooltip>
  );
  const toolbar = (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button
        variant="secondary"
        disabled={settings === undefined || retentionTarget === null}
        onClick={() => setDialog({ kind: "retention" })}
      >
        Edit retention
      </Button>
      {listed && (
        <>
          <ReadOnlyTooltip readOnly={readOnly}>
            <Button
              variant="secondary"
              disabled={readOnly || selected.length === 0}
              loading={act.isPending && act.variables.names.length > 1}
              onClick={() => protect(rows.filter((snapshot) => selected.includes(snapshot.name)))}
            >
              Protect selected
            </Button>
          </ReadOnlyTooltip>
          <ReadOnlyTooltip readOnly={readOnly}>
            <Button
              variant="danger"
              disabled={readOnly || selected.length === 0}
              onClick={() => setDialog({ kind: "remove", names: selected })}
            >
              Remove selected
            </Button>
          </ReadOnlyTooltip>
          {takeButton}
        </>
      )}
    </span>
  );

  const scopeOptions: SelectMenuOption[] = [
    { value: WHOLE_POOL, label: "Whole pool", description: "Every dataset, snapshots grouped by name" },
    ...(datasets.data?.datasets ?? []).map((item) => ({
      value: item.name,
      label: datasetPath(item.name),
      description: scopeDescription(item),
    })),
  ];
  const scopeJobs =
    scopeDataset === null || scopeDataset.jobs.length === 0
      ? undefined
      : `Target of ${scopeDataset.jobs.map((job) => job.name).join(", ")}`;
  const scopeHint = notImported ? "Wake the pool to choose a dataset" : scopeJobs;
  const scopePicker = (
    <div className="w-full max-w-80">
      <SelectMenu
        label="Scope"
        options={scopeOptions}
        value={dataset ?? WHOLE_POOL}
        placeholder={dataset === null ? "Whole pool" : datasetPath(dataset)}
        disabled={notImported}
        onChange={(value) => setScope(value === WHOLE_POOL ? null : value)}
        {...(scopeHint === undefined ? {} : { hint: scopeHint })}
      />
    </div>
  );

  // The states that need no card of their own show inside the Snapshots card; the others below its header.
  let inside: ReactNode = null;
  let below: ReactNode = null;
  if (notImported) below = <PoolNotImportedCard pool={pool} actions={actions} what="snapshots" />;
  else if (snapshots.isPending) below = <PageLoading label="Loading snapshots…" />;
  else if (snapshots.data === undefined && errorCode(snapshots.error) === "dataset-not-found")
    below = (
      <Alert
        tone="warning"
        title="This dataset is no longer on the pool"
        action={
          <Button variant="secondary" size="sm" onClick={() => setScope(null)}>
            Show the whole pool
          </Button>
        }
      >
        {`${dataset ?? ""} wasn't found. It may have been renamed or destroyed.`}
      </Alert>
    );
  else if (snapshots.data === undefined)
    below = <PageError title="Couldn't load the snapshots" error={snapshots.error} onRetry={() => void snapshots.refetch()} />;
  else if (rows.length === 0)
    inside = (
      <EmptyState
        icon="scroll-text"
        title={dataset === null ? "No snapshots yet" : `No snapshots of ${datasetPath(dataset)} yet`}
        description="NotLost takes one after each successful run of a job with automatic snapshots on. Take one now to keep the data as it is."
        action={takeButton}
      />
    );
  else inside = <DataTable columns={columns} rows={rows} rowKey="name" caption="Snapshots" highlightRowOnHover />;

  const unprotectOther = dialog?.kind === "unprotect" && isOther(dialog.snapshot);
  return (
    <div className="flex flex-col gap-4">
      {scopePicker}
      {failure !== null && <FailureAlert failure={failure} retrying={act.isPending} onRetry={() => run(failure)} />}
      <Card
        title={dataset === null ? "Snapshots" : `Snapshots of ${datasetPath(dataset)}`}
        subtitle={summary}
        actions={toolbar}
        padding={listed && rows.length === 0 ? "md" : "none"}
      >
        {inside}
      </Card>
      {below}
      {dialog?.kind === "take" && (
        <TakeSnapshotDialog poolId={pool.id} datasets={datasets.data?.datasets} dataset={dataset} onClose={close} />
      )}
      {dialog?.kind === "remove" && (
        <RemoveSnapshotsDialog
          poolId={pool.id}
          dataset={dataset}
          names={dialog.names}
          snapshots={rows}
          onRemoved={unselect}
          onClose={close}
        />
      )}
      {dialog?.kind === "retention" && settings !== undefined && retentionTarget !== null && (
        <EditRetentionDialog poolId={pool.id} target={retentionTarget} settings={settings} onClose={close} />
      )}
      {dialog?.kind === "protect-other" && (
        <ProtectOtherDialog
          snapshots={dialog.snapshots}
          dataset={dataset}
          onClose={close}
          onConfirm={() => {
            run({ action: "protect", names: dialog.snapshots.map((snapshot) => snapshot.name), dataset, confirmOther: true });
            close();
          }}
        />
      )}
      {dialog?.kind === "unprotect" && (
        <Dialog
          title={`Unprotect ${snapshotTitle(dialog.snapshot)}?`}
          description={
            unprotectOther
              ? "NotLost didn't make this snapshot. Once it's unprotected, the tool that made it, such as sanoid, may remove it, and it can be removed here. This action is recorded in the audit log."
              : dialog.snapshot.kind === "automatic"
                ? "It can then be removed, and the next prune removes it once retention no longer keeps it. This action is recorded in the audit log."
                : "It can then be removed. This action is recorded in the audit log."
          }
          onClose={close}
          actions={
            <>
              <Button variant="secondary" onClick={close}>
                Cancel
              </Button>
              <Button
                onClick={() => {
                  run({ action: "unprotect", names: [dialog.snapshot.name], dataset, confirmOther: unprotectOther });
                  close();
                }}
              >
                Unprotect
              </Button>
            </>
          }
        />
      )}
    </div>
  );
}
