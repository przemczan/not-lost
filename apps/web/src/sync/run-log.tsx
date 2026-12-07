import type { RunDetail, RunLogKind, RunLogLine, RunLogPage, RunLogQuery } from "@notlost/contracts";
import { Alert, Badge, Button, Card, cn, Switch } from "@notlost/design-system";
import { useQueries, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { formatTime, PageError } from "../ui/index.ts";
import { runLogQueryKey, runLogQueryOptions, useRunLog } from "./sync-queries.ts";
import { useRunEvents } from "./use-run-events.ts";

const lineTones: Partial<Record<RunLogKind, string>> = {
  error: "text-danger-fg",
  warning: "text-warning-fg",
};

function LogLines({ lines, errorsOnly }: { readonly lines: readonly RunLogLine[]; readonly errorsOnly: boolean }) {
  return (
    <div role="log" aria-label="Run log" className="max-h-96 overflow-auto rounded-control bg-surface-sunken p-3 type-mono">
      {lines.length === 0 ? (
        <p className="m-0 text-fg-3">{errorsOnly ? "No error lines." : "No log lines yet."}</p>
      ) : (
        lines.map((line) => (
          <div key={line.seq} data-kind={line.kind} className={cn("break-all whitespace-pre-wrap", lineTones[line.kind] ?? "text-fg-2")}>
            {line.text}
          </div>
        ))
      )}
    </div>
  );
}

function LogNotes({ run }: { readonly run: RunDetail }) {
  if (run.logTrimmed === 0) return null;
  return (
    <Alert tone="info" title="The log was trimmed">
      {`${run.logTrimmed.toLocaleString("en-GB")} older lines were dropped to keep the log under 20,000 lines. Error lines are kept.`}
    </Alert>
  );
}

/**
 * The `before` of each older page, newest first, chained from the first line of the page after it: the newest
 * page's first line, then each older page's. The chain is read again on every render, so when the newest page is
 * asked again (a run that ended, or any `invalidateSync`) and starts later, the older pages follow it and no
 * line between them goes missing. It stops once a page reaches `olderTo` (the oldest line asked for), at a page not
 * loaded yet (useQueries loads it), or with nothing older.
 */
function olderBefores(
  queryClient: QueryClient,
  runId: string,
  filter: Partial<RunLogQuery>,
  newest: RunLogPage | undefined,
  olderTo: number | null,
): number[] {
  const befores: number[] = [];
  if (olderTo === null) return befores;
  let page = newest;
  while (page !== undefined && page.hasOlder) {
    const before = page.lines[0]?.seq;
    if (before === undefined || before <= olderTo) break;
    befores.push(before);
    page = queryClient.getQueryData<RunLogPage>(runLogQueryKey(runId, { ...filter, before }));
  }
  return befores;
}

/**
 * The run's log: its newest stored lines, older pages on Show older lines, and the lines the progress stream
 * sends while the run is live (with the Live badge). Errors only asks for the error lines alone.
 */
function StoredLog({ run }: { readonly run: RunDetail }) {
  const queryClient = useQueryClient();
  const [errorsOnly, setErrorsOnly] = useState(false);
  // The seq Show older lines asked to show lines down to; null to show the newest page alone.
  const [olderTo, setOlderTo] = useState<number | null>(null);
  const filter = errorsOnly ? { errorsOnly: true } : {};
  const newest = useRunLog(run.id, filter);
  const befores = olderBefores(queryClient, run.id, filter, newest.isPlaceholderData ? undefined : newest.data, olderTo);
  const older = useQueries({ queries: befores.map((before) => runLogQueryOptions(run.id, { ...filter, before })) });

  const live = run.endedAt === null;
  const events = useRunEvents(run.id, {
    ...(newest.data === undefined ? {} : { after: newest.data.logSeq }),
    enabled: live && newest.data !== undefined,
  });

  // Once the run ended, the lines it logged after the newest one shown (missed while polling) come with the newest page.
  const shownSeq = Math.max(newest.data?.logSeq ?? 0, events.lines.at(-1)?.seq ?? 0);
  const behind = !live && newest.data !== undefined && !newest.isFetching && shownSeq < run.logSeq;
  const askedFor = useRef(-1);
  const refetchNewest = newest.refetch;
  useEffect(() => {
    if (!behind || askedFor.current === run.logSeq) return;
    askedFor.current = run.logSeq;
    void refetchNewest();
  }, [behind, run.logSeq, refetchNewest]);

  const olderPages = older.map((query) => query.data).filter((page) => page !== undefined);
  const oldestPage = olderPages.at(-1) ?? newest.data;
  const loadingOlder = older.some((query) => query.isPending);
  const liveLines = errorsOnly ? events.lines.filter((line) => line.kind === "error") : events.lines;
  const lines = [...olderPages.toReversed().flatMap((page) => page.lines), ...(newest.data?.lines ?? []), ...liveLines];

  const showOlder = () => {
    const first = oldestPage?.lines[0];
    if (!loadingOlder && first !== undefined) setOlderTo(first.seq - 1);
  };

  return (
    <Card
      title="Log"
      actions={
        <div className="flex items-center gap-3">
          {live && events.state === "open" && (
            <Badge tone="info" dot>
              Live
            </Badge>
          )}
          <Switch
            size="sm"
            label="Errors only"
            checked={errorsOnly}
            onChange={(checked) => {
              setErrorsOnly(checked);
              setOlderTo(null);
            }}
          />
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        <LogNotes run={run} />
        {newest.isPending && <p className="m-0 type-body text-fg-2">Loading the log…</p>}
        {newest.isError && newest.data === undefined && (
          <PageError title="Couldn't load the log" error={newest.error} onRetry={() => void newest.refetch()} />
        )}
        {newest.data !== undefined && (
          <>
            {(oldestPage?.hasOlder ?? false) && (
              <div>
                <Button variant="secondary" size="sm" loading={loadingOlder} onClick={showOlder}>
                  Show older lines
                </Button>
              </div>
            )}
            <LogLines lines={lines} errorsOnly={errorsOnly} />
          </>
        )}
      </div>
    </Card>
  );
}

/** The Log card: the stored and live lines, or a note once retention removed them (the summary stays). */
export function RunLog({ run }: { readonly run: RunDetail }) {
  if (run.logRemovedAt !== null) {
    return (
      <Card title="Log">
        <Alert tone="neutral" title="The log has expired">
          {`Retention removed its lines on ${formatTime(run.logRemovedAt)}. The summary above stays.`}
        </Alert>
      </Card>
    );
  }
  return <StoredLog run={run} />;
}
