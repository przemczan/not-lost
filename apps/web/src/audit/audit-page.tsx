import { auditQuerySchema, auditRoute, type AuditEntry, type AuditPage as AuditPageData } from "@notlost/contracts";
import { Badge, Card, DataTable, EmptyState, PageHeader, Pagination, Select, type DataTableColumn } from "@notlost/design-system";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { fetchJson } from "../fetch-json.ts";
import { formatUtcTime, MISSING_VALUE, PageError, PageLoading } from "../ui/index.ts";
import { auditActionLabels } from "./audit-labels.ts";

const ALL_DISKS = "";

const columns: DataTableColumn<AuditEntry>[] = [
  { key: "at", header: "When (UTC)", mono: true, render: (entry) => formatUtcTime(entry.at) },
  { key: "who", header: "Who" },
  { key: "action", header: "What", render: (entry) => auditActionLabels[entry.action] },
  { key: "disk", header: "Disk", render: (entry) => entry.disk?.name ?? MISSING_VALUE },
  {
    key: "result",
    header: "Result",
    render: (entry) =>
      entry.result === "succeeded" ? (
        <Badge tone="success" dot>
          Succeeded
        </Badge>
      ) : (
        <Badge tone="danger" dot>
          Failed
        </Badge>
      ),
  },
  { key: "detail", header: "Detail", wrap: true, muted: true },
];

function useAuditQuery(page: number, diskId: string | undefined) {
  const query = new URLSearchParams({ page: String(page) });
  if (diskId !== undefined) query.set("diskId", diskId);
  return useQuery({
    queryKey: ["audit", { page, diskId: diskId ?? null }],
    queryFn: () => fetchJson(auditRoute.response, `${auditRoute.path}?${query.toString()}`),
    placeholderData: keepPreviousData,
  });
}

function diskOptions(data: AuditPageData | undefined, diskId: string | undefined) {
  const disks = (data?.disks ?? []).map((disk) => ({ value: disk.id, label: disk.name }));
  // Until the answer names the chosen disk, the filter still has to show it.
  if (diskId !== undefined && !disks.some((disk) => disk.value === diskId)) disks.push({ value: diskId, label: diskId });
  return [{ value: ALL_DISKS, label: "All disks" }, ...disks];
}

function AuditTable({ data }: { readonly data: AuditPageData }) {
  if (data.entries.length === 0) {
    return (
      <Card>
        <EmptyState
          icon="scroll-text"
          title="Nothing has been recorded yet"
          description="Destructive actions, such as removing a snapshot, are recorded here."
        />
      </Card>
    );
  }
  return (
    <Card padding="none">
      <DataTable columns={columns} rows={data.entries} caption="Audit log" />
    </Card>
  );
}

/** `/audit`: the append-only record of destructive actions, newest first, filtered by disk. */
export function AuditPage() {
  const [params, setParams] = useSearchParams();
  const parsed = auditQuerySchema.safeParse(Object.fromEntries(params));
  const { page, diskId } = parsed.success ? parsed.data : { page: 1, diskId: undefined };
  const audit = useAuditQuery(page, diskId);

  const update = (next: { page: number; diskId: string | undefined }) => {
    const search = new URLSearchParams();
    if (next.page > 1) search.set("page", String(next.page));
    if (next.diskId !== undefined) search.set("diskId", next.diskId);
    setParams(search);
  };

  return (
    <>
      <PageHeader
        title="Audit log"
        description="A record of the destructive actions taken, kept in UTC."
        actions={
          <Select
            aria-label="Disk"
            size="sm"
            value={diskId ?? ALL_DISKS}
            options={diskOptions(audit.data, diskId)}
            onChange={(value) => update({ page: 1, diskId: value === ALL_DISKS ? undefined : value })}
          />
        }
      />
      {audit.isPending && <PageLoading label="Loading the audit log…" />}
      {audit.isError && <PageError title="Couldn't load the audit log" error={audit.error} onRetry={() => void audit.refetch()} />}
      {audit.isSuccess && (
        <>
          <AuditTable data={audit.data} />
          <Pagination
            summary={`Page ${audit.data.page} of ${audit.data.pageCount}`}
            hasPrevious={page > 1}
            hasNext={audit.data.page < audit.data.pageCount}
            loading={audit.isPlaceholderData}
            onPrevious={() => update({ page: page - 1, diskId })}
            onNext={() => update({ page: page + 1, diskId })}
          />
        </>
      )}
    </>
  );
}
