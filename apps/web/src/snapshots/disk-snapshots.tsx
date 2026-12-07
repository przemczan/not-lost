import type { ActionResult, DiskDetail, SnapshotSummary } from "@notlost/contracts";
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
  Tooltip,
  type DataTableColumn,
} from "@notlost/design-system";
import { useState, type ReactNode } from "react";
import { DiskAsleepCard, errorCode, errorMessage, formatSize } from "../disks/index.ts";
import { formatTime, MISSING_VALUE, PageError, PageLoading, RouterButtonLink } from "../ui/index.ts";
import { EditRetentionDialog } from "./edit-retention-dialog.tsx";
import { RemoveSnapshotsDialog } from "./remove-snapshots-dialog.tsx";
import { formatRetention, isSelectable, kindLabels, snapshotCount, snapshotTitle } from "./snapshot-labels.ts";
import { useRetention, useSnapshotAction, useSnapshots, type SnapshotAction } from "./snapshot-queries.ts";
import { TakeSnapshotDialog } from "./take-snapshot-dialog.tsx";

export const USED_HINT = "As ZFS reports it: it changes when neighbouring snapshots are removed. Removing shows the real space freed.";

const actionVerbs: Record<SnapshotAction, { verb: string; failed: string }> = {
  protect: { verb: "Protect", failed: "Couldn't protect" },
  unprotect: { verb: "Unprotect", failed: "Couldn't unprotect" },
};

/** A Protect or Unprotect that failed: for some snapshots with ZFS's message, or as a whole. */
interface ActionFailure {
  action: SnapshotAction;
  names: string[];
  results: ActionResult[] | null;
  message: string | null;
}

/** Disk › Files in that snapshot. */
const browsePath = (diskId: string, name: string) =>
  `/disks/${encodeURIComponent(diskId)}/files?${new URLSearchParams({ snapshot: name }).toString()}`;

type OpenDialog =
  { kind: "take" } | { kind: "remove"; names: string[] } | { kind: "retention" } | { kind: "unprotect"; snapshot: SnapshotSummary };

function SnapshotCell({ snapshot }: { readonly snapshot: SnapshotSummary }) {
  return (
    <span className="flex flex-col">
      {snapshot.label !== null && <span className="type-label text-fg-1">{snapshot.label}</span>}
      <span className={snapshot.label === null ? "font-mono text-fg-1" : "type-caption font-mono text-fg-3"}>{snapshot.name}</span>
    </span>
  );
}

function StatusCell({ snapshot }: { readonly snapshot: SnapshotSummary }) {
  const badges = [
    snapshot.protection === "protected" && (
      <Badge key="protected" tone="info">
        Protected
      </Badge>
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
            <li key={result.name}>
              <span className="font-mono">{result.name}</span>: {result.message ?? "ZFS gave no reason."}
            </li>
          ))}
        </ul>
      )}
    </Alert>
  );
}

/** `/disks/:diskId/snapshots`: the disk's snapshots, and how many are kept. */
export function DiskSnapshots({ disk }: { readonly disk: DiskDetail }) {
  const awake = disk.state.power === "awake";
  const snapshots = useSnapshots(disk.id, awake);
  const retention = useRetention(disk.id);
  const act = useSnapshotAction(disk.id);
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);

  const rows = snapshots.data?.snapshots ?? [];
  const selectable = rows.filter(isSelectable).map((snapshot) => snapshot.name);
  // A snapshot that is gone, or can no longer be selected, drops out of the selection.
  const selected = selectable.filter((name) => chosen.has(name));
  const asleep = !awake || (snapshots.isError && errorCode(snapshots.error) === "asleep");
  const listed = !asleep && snapshots.data !== undefined;

  const close = () => setDialog(null);
  const unselect = (names: readonly string[]) => setChosen((current) => new Set([...current].filter((name) => !names.includes(name))));
  const toggle = (name: string, on: boolean) =>
    setChosen((current) => (on ? new Set([...current, name]) : new Set([...current].filter((item) => item !== name))));

  const run = (action: SnapshotAction, names: string[]) => {
    setFailure(null);
    act.mutate(
      { action, names },
      {
        onSuccess: ({ results }) => {
          unselect(results.filter((result) => result.ok).map((result) => result.name));
          const failed = results.filter((result) => !result.ok);
          if (failed.length > 0) setFailure({ action, names: failed.map((result) => result.name), results, message: null });
        },
        onError: (error) => setFailure({ action, names, results: null, message: errorMessage(error) }),
      },
    );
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
    { key: "snapshot", header: "Snapshot", render: (snapshot) => <SnapshotCell snapshot={snapshot} /> },
    { key: "kind", header: "Kind", muted: true, render: (snapshot) => kindLabels[snapshot.kind] },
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
          <RouterButtonLink variant="secondary" size="sm" to={browsePath(disk.id, snapshot.name)} aria-label={`Browse ${snapshot.name}`}>
            Browse
          </RouterButtonLink>
          {snapshot.actions.includes("protect") && (
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Protect ${snapshot.name}`}
              loading={busyWith("protect", snapshot.name)}
              onClick={() => run("protect", [snapshot.name])}
            >
              Protect
            </Button>
          )}
          {snapshot.actions.includes("unprotect") && (
            <Button
              variant="secondary"
              size="sm"
              aria-label={`Unprotect ${snapshot.name}`}
              loading={busyWith("unprotect", snapshot.name)}
              onClick={() => setDialog({ kind: "unprotect", snapshot })}
            >
              Unprotect
            </Button>
          )}
        </span>
      ),
    },
  ];

  const policy = retention.data;
  const summary =
    policy === undefined ? (retention.isError ? "Retention couldn't be loaded" : "Loading retention…") : `Keeps ${formatRetention(policy)}`;
  const toolbar = (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Button variant="secondary" disabled={policy === undefined} onClick={() => setDialog({ kind: "retention" })}>
        Edit retention
      </Button>
      {listed && (
        <>
          <Button
            variant="secondary"
            disabled={selected.length === 0}
            loading={act.isPending && act.variables.names.length > 1}
            onClick={() => run("protect", selected)}
          >
            Protect selected
          </Button>
          <Button variant="danger" disabled={selected.length === 0} onClick={() => setDialog({ kind: "remove", names: selected })}>
            Remove selected
          </Button>
          <Button onClick={() => setDialog({ kind: "take" })}>Take snapshot</Button>
        </>
      )}
    </span>
  );

  // The states that need no card of their own show inside the Snapshots card; the others below its header.
  let inside: ReactNode = null;
  let below: ReactNode = null;
  if (asleep) below = <DiskAsleepCard disk={disk} what="list its snapshots" />;
  else if (snapshots.isPending) below = <PageLoading label="Loading snapshots…" />;
  else if (snapshots.data === undefined)
    below = <PageError title="Couldn't load the snapshots" error={snapshots.error} onRetry={() => void snapshots.refetch()} />;
  else if (rows.length === 0)
    inside = (
      <EmptyState
        icon="scroll-text"
        title="No snapshots yet"
        description="NotLost takes one after each successful run. Take one now to keep the disk as it is."
        action={<Button onClick={() => setDialog({ kind: "take" })}>Take snapshot</Button>}
      />
    );
  else inside = <DataTable columns={columns} rows={rows} rowKey="name" caption="Snapshots" highlightRowOnHover />;

  return (
    <div className="flex flex-col gap-4">
      {failure !== null && <FailureAlert failure={failure} retrying={act.isPending} onRetry={() => run(failure.action, failure.names)} />}
      <Card title="Snapshots" subtitle={summary} actions={toolbar} padding={listed && rows.length === 0 ? "md" : "none"}>
        {inside}
      </Card>
      {below}
      {dialog?.kind === "take" && <TakeSnapshotDialog diskId={disk.id} diskLabel={disk.label} onClose={close} />}
      {dialog?.kind === "remove" && (
        <RemoveSnapshotsDialog diskId={disk.id} names={dialog.names} snapshots={rows} onRemoved={unselect} onClose={close} />
      )}
      {dialog?.kind === "retention" && policy !== undefined && <EditRetentionDialog diskId={disk.id} saved={policy} onClose={close} />}
      {dialog?.kind === "unprotect" && (
        <Dialog
          title={`Unprotect ${snapshotTitle(dialog.snapshot)}?`}
          description={
            dialog.snapshot.kind === "automatic"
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
                  run("unprotect", [dialog.snapshot.name]);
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
