import { runFilterSchema, type RunCounts, type RunFilter, type RunSummary } from "@notlost/contracts";
import { Alert, Button, Card, DataTable, EmptyState, PageHeader, Pagination, Tag, type DataTableColumn } from "@notlost/design-system";
import { useNavigate, useSearchParams } from "react-router";
import { formatTime, MISSING_VALUE, PageError, PageLoading } from "../ui/index.ts";
import { errorMessage } from "./sync-errors.ts";
import { RunJobCell, RunLinkCell } from "./run-cells.tsx";
import { RunStatusBadge } from "./run-status-badge.tsx";
import { formatCopied, formatCount, formatDuration, runOutcomeText, runTriggerLabels } from "./sync-labels.ts";
import { useMarkRunsSeen, useRuns } from "./sync-queries.ts";

/** Run history's filter tags: every filter but `notices`, which only the Overview asks for. */
type RunHistoryFilter = Exclude<RunFilter, "notices">;

export const runFilterLabels: Record<RunHistoryFilter, string> = {
  all: "All",
  active: "Running or queued",
  failed: "Failed",
  skipped: "Skipped",
  "dry-run": "Dry runs",
};

const runHistoryFilterSchema = runFilterSchema.exclude(["notices"]);

const columns: DataTableColumn<RunSummary>[] = [
  { key: "run", header: "Run", render: (run) => <RunLinkCell run={run} /> },
  { key: "status", header: "Status", render: (run) => <RunStatusBadge run={run} /> },
  { key: "job", header: "Job", render: (run) => <RunJobCell run={run} /> },
  { key: "trigger", header: "Trigger", muted: true, render: (run) => runTriggerLabels[run.trigger] },
  { key: "queued", header: "Queued", muted: true, render: (run) => formatTime(run.queuedAt) },
  { key: "started", header: "Started", muted: true, render: (run) => formatTime(run.startedAt) },
  { key: "duration", header: "Duration", render: (run) => formatDuration(run.startedAt, run.endedAt) },
  { key: "copied", header: "Copied", render: (run) => formatCopied(run) },
  { key: "deleted", header: "Deleted", render: (run) => formatCount(run.filesDeleted, "file") },
  { key: "notice", header: "Notice", wrap: true, muted: true, render: (run) => runOutcomeText(run) ?? MISSING_VALUE },
];

/** The filter and page in the address: `/runs?filter=failed&page=2`. */
function useRunsSearch() {
  const [search, setSearch] = useSearchParams();
  const parsedFilter = runHistoryFilterSchema.safeParse(search.get("filter"));
  const filter: RunHistoryFilter = parsedFilter.success ? parsedFilter.data : "all";
  const pageNumber = Number(search.get("page"));
  const page = Number.isInteger(pageNumber) && pageNumber >= 1 ? pageNumber : 1;

  const go = (next: { filter: RunHistoryFilter; page: number }) => {
    const params = new URLSearchParams();
    if (next.filter !== "all") params.set("filter", next.filter);
    if (next.page > 1) params.set("page", String(next.page));
    setSearch(params);
  };
  return { filter, page, go };
}

function FilterTags({
  filter,
  counts,
  onChange,
}: {
  filter: RunHistoryFilter;
  counts: RunCounts | undefined;
  onChange: (filter: RunHistoryFilter) => void;
}) {
  return (
    <fieldset className="m-0 flex flex-wrap items-center gap-2 border-0 p-0">
      <legend className="sr-only">Filter runs</legend>
      {runHistoryFilterSchema.options.map((option) => (
        <Tag
          key={option}
          selected={option === filter}
          onClick={() => onChange(option)}
          {...(counts === undefined ? {} : { count: counts[option] })}
        >
          {runFilterLabels[option]}
        </Tag>
      ))}
    </fieldset>
  );
}

function MarkAllSeen() {
  const markAll = useMarkRunsSeen();
  return (
    <div className="flex flex-col items-end gap-2">
      <Button variant="secondary" loading={markAll.isPending} onClick={() => markAll.mutate({ all: true })}>
        Mark all seen
      </Button>
      {markAll.isError && (
        <Alert tone="danger" title="Couldn't mark the runs seen">
          {errorMessage(markAll.error)}
        </Alert>
      )}
    </div>
  );
}

/** `/runs`: every run of every job, newest queued first, by filter tag and page, live from the runs stream. */
export function RunsPage() {
  const navigate = useNavigate();
  const { filter, page, go } = useRunsSearch();
  const runs = useRuns({ filter, page });
  const data = runs.data;

  return (
    <>
      <PageHeader title="Run history" description="Every run of every job, newest first." actions={<MarkAllSeen />} />
      <div className="flex flex-col gap-4">
        <FilterTags filter={filter} counts={data?.counts} onChange={(next) => go({ filter: next, page: 1 })} />
        {runs.isPending && <PageLoading label="Loading runs…" />}
        {runs.isError && data === undefined && (
          <PageError title="Couldn't load the run history" error={runs.error} onRetry={() => void runs.refetch()} />
        )}
        {data !== undefined &&
          (data.runs.length === 0 ? (
            <Card>
              {/* A page past the last one, such as an old address after retention removed runs. */}
              {page > 1 ? (
                <EmptyState
                  icon="search-x"
                  title={`No runs on page ${page}`}
                  description={data.pageCount === 1 ? "There is 1 page of runs." : `There are ${data.pageCount} pages of runs.`}
                  action={<Button onClick={() => go({ filter, page: 1 })}>Go to the first page</Button>}
                />
              ) : filter === "all" ? (
                <EmptyState
                  icon="activity"
                  title="No runs yet"
                  description="A run starts when a sync job runs, by hand with Run now or on its schedule."
                  action={<Button onClick={() => void navigate("/jobs")}>Open sync jobs</Button>}
                />
              ) : (
                <EmptyState
                  icon="search-x"
                  title={`No runs in ${runFilterLabels[filter]}`}
                  description="No run matches this filter."
                  action={<Button onClick={() => go({ filter: "all", page: 1 })}>Show all runs</Button>}
                />
              )}
            </Card>
          ) : (
            <Card padding="none">
              <DataTable columns={columns} rows={data.runs} rowKey="id" caption="Runs" />
              <div className="px-4 py-3">
                <Pagination
                  aria-label="Run pages"
                  summary={`Page ${data.page} of ${data.pageCount}`}
                  hasPrevious={data.page > 1}
                  hasNext={data.page < data.pageCount}
                  loading={runs.isPlaceholderData}
                  onPrevious={() => go({ filter, page: data.page - 1 })}
                  onNext={() => go({ filter, page: data.page + 1 })}
                />
              </div>
            </Card>
          ))}
      </div>
    </>
  );
}
