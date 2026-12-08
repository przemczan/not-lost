import type { DiskSummary, Schedule, ScheduledRun, ScheduleTimeline as ScheduleTimelineData, TimelineRun } from "@notlost/contracts";
import {
  Alert,
  Button,
  Card,
  LaneTimeline,
  SegmentedControl,
  type ChartColor,
  type LaneTimelineItem,
  type LaneTimelineLane,
  type LaneTimelineTick,
} from "@notlost/design-system";
import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useDisksQuery, useNow } from "../disks/index.ts";
import { formatClock, formatTime, hostTimeZone } from "../ui/index.ts";
import { jobPath } from "./job-actions.tsx";
import { diskPath } from "./run-cells.tsx";
import { runPath } from "./run-now-dialog.tsx";
import { errorMessage } from "./sync-errors.ts";
import { describeSchedule, formatElapsed, runStatusBadge, runStatusLabels } from "./sync-labels.ts";
import { useJobs, useScheduleTimeline, type TimelineWindow } from "./sync-queries.ts";

const SYNC_JOBS_PATH = "/jobs";

const CHART_COLORS: readonly ChartColor[] = ["chart-1", "chart-2", "chart-3", "chart-4", "chart-5", "chart-6"];

const WINDOW_OPTIONS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
];

// ---------------------------------------------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------------------------------------------

/** A disk's colour: `chart-(n mod 6 + 1)` by its place in the Disks list, the same on every screen. */
export function diskChartColor(index: number): ChartColor {
  return CHART_COLORS[index % CHART_COLORS.length] ?? "chart-1";
}

/**
 * One lane per disk, in the Disks list's order, disks with nothing in the window included; with `diskId`, only that
 * disk's lane, which keeps its colour. `label` turns a disk into the lane's label.
 */
export function timelineLanes(
  disks: readonly Pick<DiskSummary, "id" | "label">[],
  diskId?: string,
  label: (disk: Pick<DiskSummary, "id" | "label">) => ReactNode = (disk) => disk.label,
): LaneTimelineLane[] {
  return disks
    .map((disk, index) => ({ id: disk.id, label: label(disk), color: diskChartColor(index) }))
    .filter((lane) => diskId === undefined || lane.id === diskId);
}

/** A pool's one lane, in the colour of the first disk it is on; the pool's id names it. */
function poolLane(disks: readonly DiskSummary[], poolId: string): LaneTimelineLane {
  const index = disks.findIndex((disk) => disk.pools.some((pool) => pool.id === poolId));
  const pool = disks[index]?.pools.find((item) => item.id === poolId);
  return { id: poolId, label: pool?.name ?? poolId, color: diskChartColor(Math.max(index, 0)) };
}

/** The lines of a scheduled run's Tooltip: its job, time, schedule and how long its last run took. */
export function scheduledTooltipLines(run: ScheduledRun, schedule: Schedule | null | undefined): string[] {
  return [
    run.jobName,
    formatTime(run.at),
    ...(schedule === undefined ? [] : [describeSchedule(schedule)]),
    run.expectedDurationMs === null ? "Never ran yet" : `Last run took ${formatElapsed(run.expectedDurationMs)}`,
  ];
}

/** The lines of a run's Tooltip: its job, start and end, and its outcome with its length; "Since …" while it runs. */
export function runTooltipLines(run: TimelineRun): string[] {
  if (run.status === "running" && run.startedAt !== null) return [run.jobName, `Since ${formatClock(run.startedAt)}`];
  const outcome = `${runStatusLabels[run.status]}${run.warning === null ? "" : " with a warning"}`;
  // Skipped before it started: only when it ended.
  if (run.startedAt === null || run.endedAt === null) return [run.jobName, formatTime(run.endedAt ?? run.startedAt), outcome];
  const elapsed = Date.parse(run.endedAt) - Date.parse(run.startedAt);
  return [run.jobName, `${formatTime(run.startedAt)} – ${formatClock(run.endedAt)}`, `${outcome} · ${formatElapsed(elapsed)}`];
}

/** A Tooltip's lines, the first in medium weight; screen readers hear them separated by commas. */
export function timelineTooltip(lines: readonly string[]): ReactNode {
  return (
    <span className="flex flex-col">
      {lines.map((line, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- the lines are fixed in order and never move.
        <span key={index} className={index === 0 ? undefined : "font-normal"}>
          {index > 0 && <span className="sr-only">, </span>}
          {line}
        </span>
      ))}
    </span>
  );
}

function plannedItem(run: ScheduledRun, schedule: Schedule | null | undefined): LaneTimelineItem {
  const at = Date.parse(run.at);
  return {
    id: `scheduled:${run.jobId}:${run.at}`,
    laneId: run.diskIds[0] ?? "",
    start: at,
    end: run.expectedDurationMs === null ? null : at + run.expectedDurationMs,
    kind: "planned",
    label: run.jobName,
    tooltip: timelineTooltip(scheduledTooltipLines(run, schedule)),
    href: jobPath(run.jobId),
  };
}

function actualItem(run: TimelineRun, now: number): LaneTimelineItem | null {
  // A queued run has neither: it is in Running now.
  const startText = run.startedAt ?? run.endedAt;
  // A run of a destroyed Pool has no Disk, so no lane to show on.
  const diskId = run.diskIds[0];
  if (run.status === "queued" || startText === null || diskId === undefined) return null;
  const start = Date.parse(startText);
  // Skipped before it started: a block at its end, as wide as the chart's minimum.
  const end = run.startedAt === null ? start : run.endedAt === null ? Math.max(start, now) : Date.parse(run.endedAt);
  const running = run.status === "running";
  return {
    id: `run:${run.id}`,
    laneId: diskId,
    start,
    end,
    kind: "actual",
    tone: runStatusBadge(run).tone,
    ongoing: running,
    label: run.jobName,
    tooltip: timelineTooltip(runTooltipLines(run)),
    href: runPath(run.id),
  };
}

/**
 * The chart's items: the scheduled runs from now on, as long as their job's last run (a pin for a job that never
 * ran), and the runs as they really went, a running one up to now. `schedules` are the jobs' schedules by id, for
 * the Tooltips.
 */
export function toTimelineItems(
  timeline: Pick<ScheduleTimelineData, "scheduled" | "runs">,
  now: number,
  schedules: ReadonlyMap<string, Schedule | null> = new Map(),
): LaneTimelineItem[] {
  const planned = timeline.scheduled.filter((run) => Date.parse(run.at) >= now).map((run) => plannedItem(run, schedules.get(run.jobId)));
  const actual = timeline.runs.flatMap((run) => actualItem(run, now) ?? []);
  return [...actual, ...planned];
}

const QUARTER_HOUR_MS = 15 * 60_000;

interface LocalParts {
  weekday: string;
  day: string;
  hour: number;
  minute: number;
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function localParts(at: number, timeZone: string): LocalParts {
  let formatter = partsFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      weekday: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    partsFormatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? "";
  return { weekday: part("weekday"), day: part("day"), hour: Number(part("hour")), minute: Number(part("minute")) };
}

/**
 * The axis in `timeZone`, found by walking the window a quarter of an hour at a time and keeping each whole hour on
 * the clock, so a day of 23 or 25 hours gets as many hourly ticks. Day: a tick every hour, a label every 3 h, and
 * midnight as the day ("Tue 8"). Week: each midnight as the day ("Mon 7"), and noon as a minor tick.
 */
export function timelineTicks(kind: TimelineWindow, from: number, to: number, timeZone: string): LaneTimelineTick[] {
  const ticks: LaneTimelineTick[] = [];
  for (let at = Math.ceil(from / QUARTER_HOUR_MS) * QUARTER_HOUR_MS; at <= to; at += QUARTER_HOUR_MS) {
    const local = localParts(at, timeZone);
    if (local.minute !== 0) continue;
    if (local.hour === 0) ticks.push({ at, label: `${local.weekday} ${local.day}`, strength: "day" });
    else if (kind === "week") {
      if (local.hour === 12) ticks.push({ at, strength: "minor" });
    } else if (local.hour % 3 === 0) ticks.push({ at, label: `${String(local.hour).padStart(2, "0")}:00`, strength: "major" });
    else ticks.push({ at, strength: "minor" });
  }
  return ticks;
}

// ---------------------------------------------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------------------------------------------

function Swatch({ className }: { readonly className: string }) {
  return <span aria-hidden="true" className={className} />;
}

const BLOCK_SWATCH = "h-2.5 w-3.5 flex-none rounded-badge border border-solid";

/** What each mark of the chart means. */
function TimelineLegend() {
  const entries: { swatch: ReactNode; label: string }[] = [
    {
      swatch: <Swatch className="h-2.5 w-3.5 flex-none rounded-badge border border-dashed border-fg-3 bg-surface-sunken" />,
      label: "Scheduled, as long as its last run",
    },
    {
      swatch: (
        <span aria-hidden="true" className="relative mx-1 h-3 w-0.5 flex-none bg-fg-3">
          <span className="absolute -top-1 left-1/2 size-1.5 -translate-x-1/2 rotate-45 border border-solid border-fg-3 bg-surface" />
        </span>
      ),
      label: "Never ran",
    },
    { swatch: <Swatch className={`${BLOCK_SWATCH} border-success bg-success-subtle`} />, label: "Succeeded" },
    { swatch: <Swatch className={`${BLOCK_SWATCH} border-danger bg-danger-subtle`} />, label: "Failed" },
    { swatch: <Swatch className={`${BLOCK_SWATCH} border-warning bg-warning-subtle`} />, label: "Skipped or warning" },
    { swatch: <Swatch className={`${BLOCK_SWATCH} border-info bg-info-subtle`} />, label: "Running" },
    { swatch: <Swatch className="h-3 w-0.5 flex-none bg-accent" />, label: "Now" },
  ];
  return (
    <ul aria-label="Legend" className="m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-1.5 p-0 type-caption text-fg-2">
      {entries.map((entry) => (
        <li key={entry.label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          {entry.swatch}
          {entry.label}
        </li>
      ))}
    </ul>
  );
}

export interface ScheduleTimelineProps {
  /** Only this disk: one lane, without its label, as the page names the disk. */
  diskId?: string;
  /** Only this pool: one lane, without its label, as the page names the pool. */
  poolId?: string;
  /** The window it opens on; the switch isn't remembered. */
  defaultWindow: TimelineWindow;
  /** Links the empty state to Sync jobs, where the jobs aren't already on the page. */
  showSyncJobsLink?: boolean;
}

/**
 * The Schedule card: one lane per disk on a Day or Week axis in the host's time zone, with past runs as they went
 * and scheduled runs as long as their job's last run. Its loading, failure and emptiness stay inside the card.
 */
export function ScheduleTimeline({ diskId, poolId, defaultWindow, showSyncJobsLink = false }: ScheduleTimelineProps) {
  const [windowKind, setWindowKind] = useState<TimelineWindow>(defaultWindow);
  const timeline = useScheduleTimeline({ window: windowKind, diskId, poolId });
  const disks = useDisksQuery();
  const jobs = useJobs({ diskId, poolId });
  const data = timeline.data;
  const now = useNow(data !== undefined);

  const ticks = useMemo(
    () => (data === undefined ? [] : timelineTicks(windowKind, Date.parse(data.from), Date.parse(data.to), data.timeZone)),
    [data, windowKind],
  );
  const schedules = useMemo(() => new Map(jobs.data?.jobs.map((job) => [job.id, job.schedule])), [jobs.data]);

  const failed = [timeline, disks].find((query) => query.isError && query.data === undefined);
  const retry = () => {
    for (const query of [timeline, disks]) if (query.isError) void query.refetch();
  };
  const diskList = disks.data?.disks;
  const lanes =
    diskList === undefined
      ? []
      : poolId !== undefined
        ? [poolLane(diskList, poolId)]
        : diskId === undefined
          ? timelineLanes(diskList, undefined, (disk) => (
              <Link to={diskPath(disk.id)} className="hover:underline">
                {disk.label}
              </Link>
            ))
          : timelineLanes(diskList, diskId);
  const timelineItems = data === undefined ? [] : toTimelineItems(data, now, schedules);
  // A pool's one lane holds every run, whichever of its disks the run names first.
  const items = poolId === undefined ? timelineItems : timelineItems.map((item) => ({ ...item, laneId: poolId }));
  const showChart = failed === undefined && data !== undefined && diskList !== undefined && items.length > 0;

  let body: ReactNode;
  if (failed !== undefined) {
    body = (
      <Alert
        tone="danger"
        title="Couldn't load the schedule"
        action={
          <Button variant="secondary" size="sm" onClick={retry}>
            Try again
          </Button>
        }
      >
        {errorMessage(failed.error)}
      </Alert>
    );
  } else if (data === undefined || diskList === undefined) {
    body = (
      <div className="flex min-h-36 items-center justify-center">
        <p className="m-0 type-body text-fg-2">Loading the schedule…</p>
      </div>
    );
  } else if (items.length === 0) {
    body = (
      <p className="m-0 py-6 text-center type-body text-fg-3">
        No scheduled runs in this window.
        {showSyncJobsLink && (
          <>
            {" "}
            <Link to={SYNC_JOBS_PATH} className="type-label hover:underline">
              Sync jobs
            </Link>
          </>
        )}
      </p>
    );
  } else {
    body = (
      <LaneTimeline
        aria-label="Schedule"
        start={Date.parse(data.from)}
        end={Date.parse(data.to)}
        now={now}
        lanes={lanes}
        items={items}
        ticks={ticks}
        hideLaneLabels={diskId !== undefined || poolId !== undefined}
        renderLink={({ href, ...rest }) => <Link to={href} {...rest} />}
      />
    );
  }

  return (
    <Card
      title="Schedule"
      subtitle={`Times in ${data?.timeZone ?? hostTimeZone()}`}
      actions={
        <SegmentedControl
          size="sm"
          aria-label="Window"
          options={WINDOW_OPTIONS}
          value={windowKind}
          onChange={(value) => setWindowKind(value === "week" ? "week" : "day")}
        />
      }
      footer={showChart ? <TimelineLegend /> : undefined}
    >
      {body}
    </Card>
  );
}
