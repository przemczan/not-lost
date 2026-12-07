import type { DiskHealth, HealthStatus, SmartAttribute, SmartReport } from "@notlost/contracts";
import {
  Alert,
  Badge,
  Button,
  cn,
  DataTable,
  DescriptionList,
  Dialog,
  Disclosure,
  Icon,
  IconButton,
  Tooltip,
  type DataTableColumn,
} from "@notlost/design-system";
import { useState } from "react";
import { formatTime, formatTimeAgo, MISSING_VALUE } from "../ui/index.ts";
import type { BadgeTone } from "./disk-labels.ts";
import { formatSize } from "./format-bytes.ts";
import {
  healthFacts,
  healthIcons,
  healthLabel,
  healthLabels,
  healthMeanings,
  healthTones,
  shortHealthFacts,
  toneTextClasses,
  type HealthFact,
} from "./health-labels.ts";
import { useNow } from "./use-now.ts";

const subtleClasses: Record<BadgeTone, string> = {
  neutral: "bg-neutral-subtle",
  success: "bg-success-subtle",
  warning: "bg-warning-subtle",
  danger: "bg-danger-subtle",
  info: "bg-info-subtle",
};

const statusOf = (health: DiskHealth | null): HealthStatus => health?.status ?? "unknown";

/** The status icon of a disk's health in its tone: a shield when it is unknown or never read. */
export function HealthStatusIcon({ health, size = 16 }: { readonly health: DiskHealth | null; readonly size?: 14 | 16 | 20 }) {
  const status = statusOf(health);
  return <Icon name={healthIcons[status]} size={size} className={toneTextClasses[healthTones[status]]} />;
}

/** The health as a toned badge with a dot: "Healthy", "Check soon", "Replace soon", "Unknown" or "Not read yet". */
export function DiskHealthBadge({ health }: { readonly health: DiskHealth | null }) {
  return (
    <Badge tone={healthTones[statusOf(health)]} dot>
      {healthLabel(health)}
    </Badge>
  );
}

/** A fact's value, as a toned badge when it is out of the normal, with its explanation under it when asked for. */
function FactValue({ fact, explain }: { readonly fact: HealthFact; readonly explain: boolean }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span>
        {fact.tone === "neutral" ? (
          fact.value
        ) : (
          <Badge tone={fact.tone} dot>
            {fact.value}
          </Badge>
        )}
      </span>
      {explain && <span className="type-caption text-fg-3">{fact.explanation}</span>}
    </div>
  );
}

/** "Read 2 h ago", with a note when the disk is asleep that the values are from that read. */
function ReadCaption({ health, asleep, now }: { readonly health: DiskHealth; readonly asleep: boolean; readonly now: number }) {
  return (
    <p className="m-0 type-caption text-fg-3">
      <span title={formatTime(health.readAt)}>Read {formatTimeAgo(health.readAt, now)}</span>
      {asleep && " · The disk is asleep: these values are from its last read."}
    </p>
  );
}

/** Why a disk has no health to show, and when NotLost reads it next. */
function unavailableText(health: DiskHealth | null): string {
  const why = health === null ? "Not read yet." : (health.unavailableReason ?? "The disk gave no SMART data.");
  const ended = /[.!?]$/.test(why) ? why : `${why}.`;
  return `${ended} NotLost reads the disk's health when it next wakes.`;
}

const failingLabels: Record<NonNullable<SmartAttribute["failing"]>, { label: string; tone: BadgeTone }> = {
  now: { label: "Failing now", tone: "danger" },
  past: { label: "Failed before", tone: "warning" },
};

const attributeColumns: DataTableColumn<SmartAttribute>[] = [
  { key: "id", header: "ID", align: "right", mono: true, width: 56 },
  {
    key: "name",
    header: "Attribute",
    wrap: true,
    render: (attribute) => (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span className={cn(attribute.failing !== null && "font-semibold")}>{attribute.name}</span>
        {attribute.failing !== null && (
          <Badge tone={failingLabels[attribute.failing].tone} size="sm" dot>
            {failingLabels[attribute.failing].label}
          </Badge>
        )}
        {attribute.prefailure && (
          <Badge size="sm" tone="neutral">
            Pre-fail
          </Badge>
        )}
      </span>
    ),
  },
  { key: "value", header: "Value", align: "right", render: (attribute) => String(attribute.value) },
  { key: "worst", header: "Worst", align: "right", render: (attribute) => String(attribute.worst) },
  { key: "threshold", header: "Threshold", align: "right", render: (attribute) => String(attribute.threshold) },
  { key: "raw", header: "Raw", mono: true, render: (attribute) => attribute.raw },
];

function AttributeTable({ report }: { readonly report: SmartReport }) {
  return (
    <Disclosure title="All SMART attributes">
      <div className="flex flex-col gap-2">
        <p className="m-0 type-caption text-fg-3">
          Value and Worst are the maker&apos;s scores, where lower is worse; an attribute fails when its value drops to its threshold.
          Pre-fail attributes predict a failure; the others only track wear.
        </p>
        <DataTable
          caption="SMART attributes"
          density="compact"
          columns={attributeColumns}
          rows={[...report.attributes]}
          rowKey={(attribute) => attribute.id}
        />
      </div>
    </Disclosure>
  );
}

function IdentityList({ report }: { readonly report: SmartReport }) {
  return (
    <DescriptionList
      labelWidth={120}
      items={[
        { label: "Model", value: report.model ?? MISSING_VALUE },
        { label: "Serial", value: report.serial ?? MISSING_VALUE, mono: true },
        { label: "Firmware", value: report.firmware ?? MISSING_VALUE, mono: true },
        ...(report.capacityBytes === null ? [] : [{ label: "Capacity", value: formatSize(report.capacityBytes) }]),
      ]}
    />
  );
}

export interface DiskHealthDialogProps {
  open: boolean;
  onClose: () => void;
  /** The disk's last read; null before the first. */
  health: DiskHealth | null;
  /** The disk's label, under the title. */
  diskLabel: string;
  /** Whether the disk is asleep now, so the values are from its last read. */
  asleep: boolean;
}

function DialogBody({ health, asleep }: { readonly health: DiskHealth | null; readonly asleep: boolean }) {
  const now = useNow(false);
  const status = statusOf(health);
  const tone = healthTones[status];
  const report = health?.report ?? null;
  return (
    // The dialog has no scroll of its own: the body scrolls when the attribute table is open.
    <div className="-mx-5 flex max-h-140 flex-col gap-4 overflow-y-auto px-5">
      <div className="flex items-start gap-3">
        <span className={cn("grid size-10 flex-none place-items-center rounded-full", subtleClasses[tone])}>
          <HealthStatusIcon health={health} size={20} />
        </span>
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className={cn("m-0 type-card-title", toneTextClasses[tone])}>{healthLabel(health)}</h3>
          <p className="m-0 type-body text-fg-2">{healthMeanings[status]}</p>
          {health !== null && <ReadCaption health={health} asleep={asleep} now={now} />}
        </div>
      </div>
      {(status === "warning" || status === "failing") && health !== null && health.reasons.length > 0 && (
        <Alert tone={tone === "danger" ? "danger" : "warning"} title={`Why it says ${healthLabels[status]}`}>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-4">
            {health.reasons.map((reason) => (
              <li key={reason.code}>{reason.message}</li>
            ))}
          </ul>
        </Alert>
      )}
      {report === null ? (
        <p className="m-0 type-body text-fg-2">{unavailableText(health)}</p>
      ) : (
        <>
          <section aria-label="Key facts">
            <DescriptionList
              labelWidth={152}
              items={healthFacts(report).map((fact) => ({ label: fact.label, value: <FactValue fact={fact} explain /> }))}
            />
          </section>
          {report.attributes.length > 0 && <AttributeTable report={report} />}
          <IdentityList report={report} />
        </>
      )}
    </div>
  );
}

/** A disk's last SMART read in full: its status and what it means, why, the key facts explained, every attribute and the disk's identity. */
export function DiskHealthDialog({ open, onClose, health, diskLabel, asleep }: DiskHealthDialogProps) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      width={640}
      title="Disk health (SMART)"
      description={diskLabel}
      actions={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      <DialogBody health={health} asleep={asleep} />
    </Dialog>
  );
}

export interface DiskHealthIconProps {
  health: DiskHealth | null;
  diskLabel: string;
  asleep: boolean;
  /** @defaultValue "sm" */
  size?: "xs" | "sm" | "md";
}

/** The health as a toned icon button, with "Health: Healthy, read 2 h ago" as its tooltip; it opens the health dialog. */
export function DiskHealthIcon({ health, diskLabel, asleep, size = "sm" }: DiskHealthIconProps) {
  const [open, setOpen] = useState(false);
  const now = useNow(false);
  const label = `Health: ${healthLabel(health)}`;
  const hint = health === null ? label : `${label}, read ${formatTimeAgo(health.readAt, now)}`;
  return (
    <>
      <Tooltip content={hint}>
        <IconButton label={label} size={size} icon={<HealthStatusIcon health={health} />} onClick={() => setOpen(true)} />
      </Tooltip>
      <DiskHealthDialog open={open} onClose={() => setOpen(false)} health={health} diskLabel={diskLabel} asleep={asleep} />
    </>
  );
}

export interface DiskHealthSectionProps {
  health: DiskHealth | null;
  diskLabel: string;
  asleep: boolean;
}

/** The health part of the disk page's Space & health card: the status, a few facts and Show SMART details. */
export function DiskHealthSection({ health, diskLabel, asleep }: DiskHealthSectionProps) {
  const [open, setOpen] = useState(false);
  const now = useNow(false);
  const report = health?.report ?? null;
  return (
    <section aria-label="Health" className="flex flex-col gap-3">
      <div className="flex items-start gap-2">
        <span className="pt-0.5">
          <HealthStatusIcon health={health} size={20} />
        </span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="type-label text-fg-1">Health: {healthLabel(health)}</span>
          {health !== null && <ReadCaption health={health} asleep={asleep} now={now} />}
        </div>
      </div>
      {report === null ? (
        <p className="m-0 type-body-sm text-fg-3">{unavailableText(health)}</p>
      ) : (
        <>
          {health !== null && health.reasons.length > 0 && (
            <ul className="m-0 flex list-disc flex-col gap-1 pl-4 type-body-sm text-fg-2">
              {health.reasons.map((reason) => (
                <li key={reason.code}>{reason.message}</li>
              ))}
            </ul>
          )}
          <DescriptionList
            labelWidth={120}
            items={shortHealthFacts(report).map((fact) => ({ label: fact.label, value: <FactValue fact={fact} explain={false} /> }))}
          />
        </>
      )}
      {health !== null && (
        <div>
          <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
            Show SMART details
          </Button>
        </div>
      )}
      <DiskHealthDialog open={open} onClose={() => setOpen(false)} health={health} diskLabel={diskLabel} asleep={asleep} />
    </section>
  );
}
