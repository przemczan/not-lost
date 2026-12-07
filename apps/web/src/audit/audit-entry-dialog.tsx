import type { AuditEntry } from "@notlost/contracts";
import { Badge, Button, DescriptionList, Dialog } from "@notlost/design-system";
import { formatUtcTime, MISSING_VALUE } from "../ui/index.ts";
import { auditActionLabels } from "./audit-labels.ts";

/** The result of an audit entry as the table and the dialog show it. */
export function AuditResultBadge({ result }: { readonly result: AuditEntry["result"] }) {
  return result === "succeeded" ? (
    <Badge tone="success" dot>
      Succeeded
    </Badge>
  ) : (
    <Badge tone="danger" dot>
      Failed
    </Badge>
  );
}

export interface AuditEntryDialogProps {
  /** The entry to show; the dialog is closed while this is undefined. */
  entry: AuditEntry | undefined;
  onClose: () => void;
}

/** One audit entry in full: its fields and the whole Detail, with its line breaks kept. */
export function AuditEntryDialog({ entry, onClose }: AuditEntryDialogProps) {
  return (
    <Dialog
      open={entry !== undefined}
      onClose={onClose}
      width={600}
      title={entry === undefined ? undefined : auditActionLabels[entry.action]}
      description={entry === undefined ? undefined : `Recorded ${formatUtcTime(entry.at)} UTC`}
      actions={
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      }
    >
      {entry !== undefined && (
        <div className="flex flex-col gap-4">
          <DescriptionList
            labelWidth={96}
            items={[
              { label: "When (UTC)", value: formatUtcTime(entry.at), mono: true },
              { label: "Who", value: entry.who },
              { label: "What", value: auditActionLabels[entry.action] },
              { label: "Disk", value: entry.disk?.name ?? MISSING_VALUE },
              { label: "Result", value: <AuditResultBadge result={entry.result} /> },
            ]}
          />
          <div>
            <h3 className="m-0 mb-1 type-caption text-fg-3">Detail</h3>
            <pre className="m-0 max-h-75 overflow-y-auto rounded-control bg-surface-sunken p-3 font-mono type-mono wrap-anywhere whitespace-pre-wrap text-fg-1">
              {entry.detail}
            </pre>
          </div>
        </div>
      )}
    </Dialog>
  );
}
