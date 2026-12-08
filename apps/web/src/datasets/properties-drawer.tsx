import {
  datasetPropertyNames,
  type DatasetPropertiesResponse,
  type DatasetPropertyChanges,
  type DatasetPropertyName,
  type PropertySource,
} from "@notlost/contracts";
import { Alert, Button, Drawer, Icon, Switch } from "@notlost/design-system";
import { useState } from "react";
import { AskDialog, errorCode, errorMessage } from "../disks/index.ts";
import { PageError } from "../ui/index.ts";
import { datasetErrorText, parentOf } from "./dataset-labels.ts";
import {
  bytesOf,
  MOUNTPOINT_HINT,
  mountpointDraftOf,
  mountpointOf,
  PROPERTY_LABELS,
  propertyRefusalText,
  refusedProperty,
  ROOT_MOUNTED_REASON,
  sizeDraftOf,
  type MountpointDraft,
  type Parsed,
  type SizeDraft,
} from "./dataset-property-labels.ts";
import { useDatasetProperties, useSetDatasetProperties } from "./dataset-queries.ts";
import { JobsWarning, ReadOnlyJobsWarning, RootMountpointJobsWarning } from "./jobs-warning.tsx";
import { CompressionSelect, MountpointField, PropertyRow, SizeField, type SourceView } from "./property-fields.tsx";
import { useEndBrowsingAsk } from "./use-end-browsing-ask.ts";

interface Reading<Value> {
  readonly value: Value;
  readonly source: PropertySource;
  readonly inheritedFrom: string | null;
  readonly valueIfInherited: Value;
}

/** How a row's control holds its value, and what it reads as. */
interface Codec<Draft, Value> {
  readonly draftOf: (value: Value) => Draft;
  readonly read: (draft: Draft) => Parsed<Value>;
}

function same<Value>(): Codec<Value, Value> {
  return { draftOf: (value) => value, read: (value) => ({ ok: true, value }) };
}
const sizeCodec: Codec<SizeDraft, number | null> = { draftOf: sizeDraftOf, read: (draft) => bytesOf(draft, "None") };
const mountpointCodec: Codec<MountpointDraft, string | null> = {
  draftOf: mountpointDraftOf,
  read: (draft) => mountpointOf(draft, "Not mounted"),
};

type RowState<Draft> = { readonly kind: "saved" } | { readonly kind: "inherit" } | { readonly kind: "edit"; readonly draft: Draft };

function sourceOf(reading: Reading<unknown>): SourceView {
  if (reading.source === "local") return { kind: "local" };
  if (reading.source === "inherited" && reading.inheritedFrom !== null) return { kind: "inherited", from: reading.inheritedFrom };
  return { kind: "default" };
}

/** One property of the drawer, as its row shows it. */
interface RowModel<Draft, Value> {
  /** What the control shows: the saved value, the one it would inherit, or the one typed. */
  readonly draft: Draft;
  readonly setDraft: (draft: Draft) => void;
  /** Only while the value is set here and not inherited already. */
  readonly inherit: (() => void) | undefined;
  /** Undefined while it is as saved, `"inherit"` after Inherit. */
  readonly change: Value | "inherit" | undefined;
  /** Why what is typed can't be saved. */
  readonly problem: string | undefined;
  readonly source: SourceView;
}

/** A property's row, or undefined for one the Dataset or Zvol doesn't answer. */
function usePropertyRow<Draft, Value>(
  reading: Reading<Value> | undefined,
  codec: Codec<Draft, Value>,
  inheritsFrom: string | null,
): RowModel<Draft, Value> | undefined {
  const [state, setState] = useState<RowState<Draft>>({ kind: "saved" });
  if (reading === undefined) return undefined;
  const saved = codec.draftOf(reading.value);
  const draft = state.kind === "edit" ? state.draft : state.kind === "inherit" ? codec.draftOf(reading.valueIfInherited) : saved;
  const parsed = codec.read(draft);
  const unchanged =
    state.kind === "saved" ||
    (state.kind === "edit" && (JSON.stringify(draft) === JSON.stringify(saved) || (parsed.ok && parsed.value === reading.value)));
  const change: Value | "inherit" | undefined = unchanged
    ? undefined
    : state.kind === "inherit"
      ? "inherit"
      : parsed.ok
        ? parsed.value
        : undefined;
  const source: SourceView = unchanged
    ? sourceOf(reading)
    : state.kind === "inherit"
      ? inheritsFrom === null
        ? { kind: "default" }
        : { kind: "inherited", from: inheritsFrom }
      : { kind: "changed" };
  return {
    draft,
    setDraft: (next) => setState({ kind: "edit", draft: next }),
    inherit: reading.source === "local" && state.kind !== "inherit" ? () => setState({ kind: "inherit" }) : undefined,
    change,
    problem: unchanged || parsed.ok ? undefined : parsed.problem,
    source,
  };
}

/** Only the rows that changed: a value, or `"inherit"`. */
function changesOf(rows: RowModels): DatasetPropertyChanges {
  const changes: DatasetPropertyChanges = {};
  for (const name of datasetPropertyNames) {
    const change = rows[name]?.change;
    if (change !== undefined) Object.assign(changes, { [name]: change });
  }
  return changes;
}

export interface PropertiesDrawerProps {
  readonly poolId: string;
  /** The Dataset or Zvol by full name; the answer's type decides which rows show. */
  readonly dataset: string;
  /** Someone is browsing the Pool: ending the session is asked before a new mountpoint is sent. */
  readonly browsing: boolean;
  /**
   * Why nothing can be changed now, such as a Pool open read-only (devices 0012): the values show, and the controls and
   * Save changes are disabled.
   */
  readonly saveBlocked?: string | null;
  /** Called once the changes are saved. */
  readonly onSaved: () => void;
  readonly onClose: () => void;
}

/**
 * The Properties drawer: one row per property that applies, each with its control, its source and Inherit while it
 * is set here. Save changes sends only what changed; a refusal about one property shows on its field.
 */
export function PropertiesDrawer({ poolId, dataset, browsing, saveBlocked = null, onSaved, onClose }: PropertiesDrawerProps) {
  const query = useDatasetProperties(poolId, dataset);
  const save = useSetDatasetProperties(poolId);
  const ask = useEndBrowsingAsk();
  const properties = query.data?.properties;
  // The parent's value is what Inherit takes; the root dataset takes the default, and ZFS never inherits a quota or
  // a reservation: Inherit there sets none.
  const parent = parentOf(dataset);
  const rows: RowModels = {
    compression: usePropertyRow(properties?.compression, same<string>(), parent),
    quotaBytes: usePropertyRow(properties?.quotaBytes, sizeCodec, null),
    reservationBytes: usePropertyRow(properties?.reservationBytes, sizeCodec, null),
    mountpoint: usePropertyRow(properties?.mountpoint, mountpointCodec, parent),
    readOnly: usePropertyRow(properties?.readOnly, same<boolean>(), parent),
    accessTime: usePropertyRow(properties?.accessTime, same<boolean>(), parent),
  };
  const changes = changesOf(rows);
  const changed = Object.keys(changes).length > 0;
  const hasProblem = Object.values(rows).some((row) => row?.problem !== undefined);
  const refused = refusedProperty(save.error);
  const refusedRow = refused !== undefined && rows[refused] !== undefined ? refused : undefined;

  const errorOf = (name: DatasetPropertyName): string | undefined =>
    rows[name]?.problem ?? (name === refusedRow ? (propertyRefusalText(save.error) ?? errorMessage(save.error)) : undefined);

  const send = (endBrowsing: boolean) => {
    if (browsing && !endBrowsing && changes.mountpoint !== undefined) {
      ask.open();
      return;
    }
    save.mutate(
      { dataset, changes, ...(endBrowsing ? { endBrowsing: true } : {}) },
      {
        onSuccess: () => {
          ask.close();
          onSaved();
        },
        onError: (error) => {
          if (errorCode(error) === "browse-open" && !endBrowsing) {
            // The ask takes over: the refusal is its question, not a failure to show once it is cancelled.
            save.reset();
            ask.open();
          } else ask.close();
        },
      },
    );
  };

  const edit =
    <Draft,>(setDraft: (draft: Draft) => void) =>
    (draft: Draft) => {
      if (save.isError) save.reset();
      setDraft(draft);
    };

  return (
    <>
      <Drawer
        title="Properties"
        description={<span className="font-mono break-all">{dataset}</span>}
        onClose={onClose}
        footer={
          <>
            <Button variant="secondary" disabled={save.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button
              disabled={saveBlocked !== null || query.data === undefined || !changed || hasProblem}
              loading={save.isPending && !ask.asking}
              onClick={() => send(false)}
            >
              Save changes
            </Button>
          </>
        }
      >
        {query.isPending ? (
          <output className="flex items-center justify-center gap-2 py-8 type-body text-fg-2">
            <Icon name="loader-circle" className="animate-spin" />
            <span>Loading properties…</span>
          </output>
        ) : query.isError ? (
          <PageError title="Couldn't load the properties" error={query.error} onRetry={() => void query.refetch()} />
        ) : (
          <div className="flex flex-col gap-5">
            {saveBlocked !== null && <Alert tone="info">{`${saveBlocked}: its properties show, but can't be changed now.`}</Alert>}
            {save.isError && refusedRow === undefined && (
              <Alert tone="danger" title="Couldn't save the properties">
                {datasetErrorText(save.error)}
              </Alert>
            )}
            {changes.mountpoint !== undefined &&
              (parent === null ? <RootMountpointJobsWarning jobs={query.data.jobsCopyingInto} /> : <JobsWarning dataset={query.data} />)}
            {changes.readOnly !== undefined && rows.readOnly?.draft === true && <ReadOnlyJobsWarning jobs={query.data.jobsCopyingInto} />}
            <PropertyRows
              response={query.data}
              rows={rows}
              root={parent === null}
              errorOf={errorOf}
              edit={edit}
              disabled={saveBlocked !== null || save.isPending}
            />
          </div>
        )}
      </Drawer>
      <AskDialog action={ask.actionFor(() => send(true), save.isPending)} verb="save" outcome="saves the changes" whose="this pool's" />
    </>
  );
}

interface RowModels {
  readonly compression: RowModel<string, string> | undefined;
  readonly quotaBytes: RowModel<SizeDraft, number | null> | undefined;
  readonly reservationBytes: RowModel<SizeDraft, number | null> | undefined;
  readonly mountpoint: RowModel<MountpointDraft, string | null> | undefined;
  readonly readOnly: RowModel<boolean, boolean> | undefined;
  readonly accessTime: RowModel<boolean, boolean> | undefined;
}

interface PropertyRowsProps {
  readonly response: DatasetPropertiesResponse;
  readonly rows: RowModels;
  readonly root: boolean;
  readonly errorOf: (name: DatasetPropertyName) => string | undefined;
  readonly edit: <Draft>(setDraft: (draft: Draft) => void) => (draft: Draft) => void;
  readonly disabled: boolean;
}

/** The rows that apply, in the drawer's order: a Zvol answers compression and read-only only. */
function PropertyRows({ response, rows, root, errorOf, edit, disabled }: PropertyRowsProps) {
  const { compression, quotaBytes, reservationBytes, mountpoint, readOnly, accessTime } = rows;
  const props = response.properties;
  const switchRow = (name: "readOnly" | "accessTime", row: RowModel<boolean, boolean>) => (
    <PropertyRow label={PROPERTY_LABELS[name]} beside source={row.source} onInherit={row.inherit} error={errorOf(name)} disabled={disabled}>
      {(wiring) => <Switch {...wiring} checked={row.draft} disabled={disabled} onChange={edit(row.setDraft)} />}
    </PropertyRow>
  );
  const sizeRow = (name: "quotaBytes" | "reservationBytes", row: RowModel<SizeDraft, number | null>) => (
    <PropertyRow label={PROPERTY_LABELS[name]} source={row.source} onInherit={row.inherit} error={errorOf(name)} disabled={disabled}>
      {(wiring) => (
        <SizeField
          wiring={wiring}
          label={PROPERTY_LABELS[name]}
          draft={row.draft}
          emptyLabel="None"
          disabled={disabled}
          onChange={edit(row.setDraft)}
        />
      )}
    </PropertyRow>
  );
  return (
    <>
      {compression !== undefined && (
        <PropertyRow
          label={PROPERTY_LABELS.compression}
          source={compression.source}
          onInherit={compression.inherit}
          error={errorOf("compression")}
          disabled={disabled}
        >
          {(wiring) => (
            <CompressionSelect
              wiring={wiring}
              value={compression.draft}
              algorithms={response.compressionAlgorithms}
              kept={[props.compression.value, props.compression.valueIfInherited]}
              disabled={disabled}
              onChange={edit(compression.setDraft)}
            />
          )}
        </PropertyRow>
      )}
      {quotaBytes !== undefined && sizeRow("quotaBytes", quotaBytes)}
      {reservationBytes !== undefined && sizeRow("reservationBytes", reservationBytes)}
      {mountpoint !== undefined && (
        <PropertyRow
          label={PROPERTY_LABELS.mountpoint}
          hint={MOUNTPOINT_HINT}
          source={mountpoint.source}
          onInherit={mountpoint.inherit}
          error={errorOf("mountpoint")}
          disabled={disabled}
        >
          {(wiring) => (
            <MountpointField
              wiring={wiring}
              draft={mountpoint.draft}
              emptyLabel="Not mounted"
              emptyDisabledReason={root ? ROOT_MOUNTED_REASON : undefined}
              disabled={disabled}
              onChange={edit(mountpoint.setDraft)}
            />
          )}
        </PropertyRow>
      )}
      {readOnly !== undefined && switchRow("readOnly", readOnly)}
      {accessTime !== undefined && switchRow("accessTime", accessTime)}
    </>
  );
}
