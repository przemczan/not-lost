import { Button, Checkbox, Input, Select } from "@notlost/design-system";
import { useId, type ReactNode } from "react";
import { compressionLabel, SIZE_UNITS, type MountpointDraft, type SizeDraft } from "./dataset-property-labels.ts";

/** What a row gives its main control: its name, and its hint or error. */
export interface ControlWiring {
  readonly "aria-labelledby": string;
  readonly "aria-describedby"?: string;
  readonly "aria-invalid"?: true;
}

/** Where a property's value comes from, as the line under its control says. */
export type SourceView =
  | { readonly kind: "local" }
  | { readonly kind: "inherited"; readonly from: string }
  | { readonly kind: "default" }
  | { readonly kind: "changed" };

const SOURCE_TEXT = { local: "Set here", default: "Default", changed: "Set here when saved" } as const;

function SourceLine({ source }: { readonly source: SourceView }) {
  if (source.kind !== "inherited") return <>{SOURCE_TEXT[source.kind]}</>;
  return (
    <>
      Inherited from <span className="font-mono break-all">{source.from}</span>
    </>
  );
}

export interface PropertyRowProps {
  readonly label: string;
  /** The control, given the row's wiring. */
  readonly children: (wiring: ControlWiring) => ReactNode;
  /** A control that sits beside the label instead of under it: a Switch. */
  readonly beside?: boolean;
  readonly hint?: string;
  /** Replaces the hint. */
  readonly error?: string | undefined;
  /** The line under the control; none in New dataset. */
  readonly source?: SourceView;
  /** Shows **Inherit**: only while the value is set here. */
  readonly onInherit?: (() => void) | undefined;
  readonly disabled?: boolean;
}

/** One property: its label, an Inherit button while it is set here, its control, its hint or error, and its source. */
export function PropertyRow({ label, children, beside = false, hint, error, source, onInherit, disabled = false }: PropertyRowProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const messageId = `${id}-message`;
  const message = error ?? hint;
  const wiring: ControlWiring = {
    "aria-labelledby": labelId,
    ...(message === undefined ? {} : { "aria-describedby": messageId }),
    ...(error === undefined ? {} : { "aria-invalid": true }),
  };
  const changed = source?.kind === "changed";
  return (
    <fieldset aria-labelledby={labelId} className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <div className="flex min-h-control-sm items-center gap-2">
        <span id={labelId} className="flex-1 type-label text-fg-1">
          {label}
        </span>
        {onInherit !== undefined && (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={onInherit}>
            Inherit
          </Button>
        )}
        {beside && children(wiring)}
      </div>
      {!beside && children(wiring)}
      {message !== undefined && (
        <p id={messageId} className={error === undefined ? "m-0 type-caption text-fg-3" : "m-0 type-caption text-danger-fg"}>
          {message}
        </p>
      )}
      {source !== undefined && (
        <p className={changed ? "m-0 type-caption font-medium text-accent-subtle-fg" : "m-0 type-caption text-fg-3"}>
          <SourceLine source={source} />
        </p>
      )}
    </fieldset>
  );
}

export interface CompressionSelectProps {
  readonly wiring: ControlWiring;
  readonly value: string;
  /** The host's algorithms besides `off`. */
  readonly algorithms: readonly string[];
  /** Values read outside the list (`on`, `gzip-9`): each gets its own option, so it is kept unless changed. */
  readonly kept: readonly (string | null)[];
  /** An option before Off, such as "Inherit (lz4)" in New dataset, by its value and label. */
  readonly first?: { readonly value: string; readonly label: string };
  readonly onChange: (value: string) => void;
  readonly disabled?: boolean;
}

/** Compression: Off, the host's algorithms, and any value read outside them. */
export function CompressionSelect({ wiring, value, algorithms, kept, first, onChange, disabled = false }: CompressionSelectProps) {
  const values = [...new Set(["off", ...algorithms, ...kept.filter((item): item is string => item !== null && item !== first?.value)])];
  const options = values.map((item) => ({ value: item, label: compressionLabel(item) }));
  return (
    <Select
      {...wiring}
      className="w-52"
      options={first === undefined ? options : [first, ...options]}
      value={value}
      disabled={disabled}
      onChange={onChange}
    />
  );
}

export interface SizeFieldProps {
  readonly wiring: ControlWiring;
  readonly label: string;
  readonly draft: SizeDraft;
  /** The box for no size: None, or Inherit in New dataset. */
  readonly emptyLabel: string;
  readonly onChange: (draft: SizeDraft) => void;
  readonly disabled?: boolean;
}

/** A size: an amount beside a GB or TB Select, and a box for none. The amount and unit are disabled while it is ticked. */
export function SizeField({ wiring, label, draft, emptyLabel, onChange, disabled = false }: SizeFieldProps) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex items-center gap-2">
        <Input
          {...wiring}
          className="w-28"
          inputMode="decimal"
          autoComplete="off"
          value={draft.amount}
          disabled={disabled || draft.empty}
          onChange={(event) => onChange({ ...draft, amount: event.target.value })}
        />
        <Select
          aria-label={`${label} unit`}
          className="w-20"
          options={Object.keys(SIZE_UNITS)}
          value={draft.unit}
          disabled={disabled || draft.empty}
          onChange={(unit) => onChange({ ...draft, unit: unit === "TB" ? "TB" : "GB" })}
        />
      </div>
      <Checkbox label={emptyLabel} checked={draft.empty} disabled={disabled} onChange={(empty) => onChange({ ...draft, empty })} />
    </div>
  );
}

export interface MountpointFieldProps {
  readonly wiring: ControlWiring;
  readonly draft: MountpointDraft;
  /** The box for none: Not mounted, or Inherit in New dataset. */
  readonly emptyLabel: string;
  /** Why the box can't be ticked, shown under it: the root dataset stays mounted. */
  readonly emptyDisabledReason?: string | undefined;
  readonly onChange: (draft: MountpointDraft) => void;
  readonly disabled?: boolean;
}

/** A mountpoint: a mono path, and a box for none. The path is disabled while the box is ticked. */
export function MountpointField({ wiring, draft, emptyLabel, emptyDisabledReason, onChange, disabled = false }: MountpointFieldProps) {
  return (
    <div className="flex flex-col gap-2">
      <Input
        {...wiring}
        inputClassName="font-mono"
        autoComplete="off"
        spellCheck={false}
        maxLength={4096}
        value={draft.path}
        disabled={disabled || draft.empty}
        onChange={(event) => onChange({ ...draft, path: event.target.value })}
      />
      <Checkbox
        label={emptyLabel}
        checked={draft.empty}
        // Only ticking it is barred: a root dataset read as not mounted can still be given a path.
        disabled={disabled || (emptyDisabledReason !== undefined && !draft.empty)}
        onChange={(empty) => onChange({ ...draft, empty })}
        {...(emptyDisabledReason === undefined ? {} : { description: emptyDisabledReason })}
      />
    </div>
  );
}
