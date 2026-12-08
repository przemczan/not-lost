import type { ScheduledRun, ScheduleTimeline as ScheduleTimelineData, TimelineRun } from "@notlost/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { makeDisk, mockApi, summaryOf, TEST_TIME_ZONE } from "../../test/index.ts";
import { createQueryClient } from "../app.tsx";
import { formatClock, formatTime } from "../ui/index.ts";
import {
  runTooltipLines,
  ScheduleTimeline,
  scheduledTooltipLines,
  timelineLanes,
  timelineTicks,
  toTimelineItems,
} from "./schedule-timeline.tsx";
import { timelineWindowBounds } from "./sync-queries.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-07T13:30:00.000Z");

function scheduled(overrides: Partial<ScheduledRun> = {}): ScheduledRun {
  return {
    jobId: "j1",
    jobName: "Photos",
    poolId: "p1",
    diskIds: ["d1"],
    at: "2026-12-07T19:00:00.000Z",
    expectedDurationMs: HOUR,
    ...overrides,
  };
}

function timelineRun(overrides: Partial<TimelineRun> = {}): TimelineRun {
  return {
    id: "r1",
    jobId: "j1",
    jobName: "Photos",
    poolId: "p1",
    diskIds: ["d1"],
    status: "succeeded",
    startedAt: "2026-12-07T08:00:00.000Z",
    endedAt: "2026-12-07T08:47:00.000Z",
    warning: null,
    ...overrides,
  };
}

function timelineOf(overrides: Partial<ScheduleTimelineData> = {}): ScheduleTimelineData {
  return {
    timeZone: "Europe/Warsaw",
    from: new Date(NOW - 12 * HOUR).toISOString(),
    to: new Date(NOW + 12 * HOUR).toISOString(),
    scheduled: [],
    runs: [],
    ...overrides,
  };
}

/** A Tooltip's text as screen readers hear it: its lines separated by commas. */
function tooltipText(node: ReactNode): string {
  return render(<>{node}</>).container.textContent ?? "";
}

describe("Schedule timeline: window", () => {
  it("spans 12 h on each side of now for Day, and a day back and 6 ahead for Week", () => {
    expect(timelineWindowBounds("day", NOW)).toEqual({ from: NOW - 12 * HOUR, to: NOW + 12 * HOUR });
    expect(timelineWindowBounds("week", NOW)).toEqual({ from: NOW - DAY, to: NOW + 6 * DAY });
  });
});

describe("Schedule timeline: items", () => {
  it("draws a scheduled run from its time for as long as its job's last run, opening the job", () => {
    const [item] = toTimelineItems(timelineOf({ scheduled: [scheduled()] }), NOW);
    expect(item).toMatchObject({
      laneId: "d1",
      kind: "planned",
      start: Date.parse("2026-12-07T19:00:00.000Z"),
      end: Date.parse("2026-12-07T20:00:00.000Z"),
      label: "Photos",
      href: "/jobs/j1",
    });
  });

  it("draws a job that never ran as a marker, and drops scheduled runs before now", () => {
    const items = toTimelineItems(
      timelineOf({
        scheduled: [
          scheduled({ jobId: "j0", jobName: "Old", at: "2026-12-07T10:00:00.000Z" }),
          scheduled({ jobId: "j2", jobName: "Laptop", at: "2026-12-07T17:30:00.000Z", expectedDurationMs: null }),
        ],
      }),
      NOW,
    );
    expect(items.map((item) => item.label)).toEqual(["Laptop"]);
    expect(items[0]).toMatchObject({ start: Date.parse("2026-12-07T17:30:00.000Z"), end: null, href: "/jobs/j2" });
  });

  it("draws runs as they went, toned like their Status badge, opening the run", () => {
    const runs = [
      timelineRun({ id: "ok" }),
      timelineRun({ id: "warn", warning: { code: "files-vanished", message: "Gone." } }),
      timelineRun({ id: "failed", status: "failed" }),
      timelineRun({ id: "skipped", status: "skipped", startedAt: "2026-12-07T08:00:00.000Z" }),
      timelineRun({ id: "cancelled", status: "cancelled" }),
    ];
    const items = toTimelineItems(timelineOf({ runs }), NOW);
    expect(items.map((item) => [item.id, item.kind, item.tone, item.ongoing])).toEqual([
      ["run:ok", "actual", "success", false],
      ["run:warn", "actual", "warning", false],
      ["run:failed", "actual", "danger", false],
      ["run:skipped", "actual", "warning", false],
      ["run:cancelled", "actual", "neutral", false],
    ]);
    expect(items[0]).toMatchObject({
      start: Date.parse("2026-12-07T08:00:00.000Z"),
      end: Date.parse("2026-12-07T08:47:00.000Z"),
      href: "/runs/ok",
    });
  });

  it("draws a running run as ongoing up to now, in the info tone", () => {
    const run = timelineRun({ status: "running", startedAt: "2026-12-07T13:00:00.000Z", endedAt: null });
    const [item] = toTimelineItems(timelineOf({ runs: [run] }), NOW);
    expect(item).toMatchObject({ start: Date.parse("2026-12-07T13:00:00.000Z"), end: NOW, tone: "info", ongoing: true });
  });

  it("draws a run skipped before it started at its end, and leaves out queued runs", () => {
    const skipped = timelineRun({ id: "s", status: "skipped", startedAt: null, endedAt: "2026-12-07T09:00:00.000Z" });
    const queued = timelineRun({ id: "q", status: "queued", startedAt: null, endedAt: null });
    const items = toTimelineItems(timelineOf({ runs: [skipped, queued] }), NOW);
    const at = Date.parse("2026-12-07T09:00:00.000Z");
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "run:s", start: at, end: at, tone: "warning" });
  });

  it("still links the run of a deleted job", () => {
    const [item] = toTimelineItems(timelineOf({ runs: [timelineRun({ id: "orphan", jobId: null })] }), NOW);
    expect(item?.href).toBe("/runs/orphan");
  });
});

describe("Schedule timeline: tooltips", () => {
  it("shows a scheduled run's time, schedule and last run's length, or that it never ran", () => {
    const run = scheduled({ expectedDurationMs: 3 * HOUR + 42 * 60_000 });
    expect(scheduledTooltipLines(run, { kind: "weekly", weekdays: [1, 4], time: "03:30" })).toEqual([
      "Photos",
      formatTime(run.at),
      "Mon, Thu at 03:30",
      "Last run took 3 h 42 min",
    ]);
    expect(scheduledTooltipLines(scheduled({ expectedDurationMs: null }), undefined)).toEqual([
      "Photos",
      formatTime(run.at),
      "Never ran yet",
    ]);
  });

  it("shows a past run's start and end and its outcome with its length", () => {
    const run = timelineRun({ warning: { code: "files-vanished", message: "Gone." } });
    expect(runTooltipLines(run)).toEqual([
      "Photos",
      `${formatTime(run.startedAt)} – ${formatClock(run.endedAt)}`,
      "Succeeded with a warning · 47 min 0 s",
    ]);
    expect(runTooltipLines(timelineRun({ status: "failed" }))[2]).toBe("Failed · 47 min 0 s");
  });

  it("shows since when a run is running", () => {
    const run = timelineRun({ status: "running", startedAt: "2026-12-07T13:00:00.000Z", endedAt: null });
    expect(runTooltipLines(run)).toEqual(["Photos", `Since ${formatClock(run.startedAt)}`]);
  });

  it("names the job and its lines, separated for screen readers", () => {
    const [item] = toTimelineItems(timelineOf({ scheduled: [scheduled({ expectedDurationMs: null })] }), NOW, new Map([["j1", null]]));
    expect(tooltipText(item?.tooltip)).toBe(`Photos, ${formatTime("2026-12-07T19:00:00.000Z")}, None, Never ran yet`);
  });
});

describe("Schedule timeline: lanes", () => {
  const disks = Array.from({ length: 8 }, (_, index) => ({ id: `d${index + 1}`, label: `Disk ${index + 1}` }));

  it("has a lane per disk in the Disks list's order, coloured chart-(n mod 6 + 1)", () => {
    expect(timelineLanes(disks).map((lane) => [lane.id, lane.color])).toEqual([
      ["d1", "chart-1"],
      ["d2", "chart-2"],
      ["d3", "chart-3"],
      ["d4", "chart-4"],
      ["d5", "chart-5"],
      ["d6", "chart-6"],
      ["d7", "chart-1"],
      ["d8", "chart-2"],
    ]);
  });

  it("keeps one disk's colour when it is the only lane", () => {
    expect(timelineLanes(disks, "d3")).toEqual([{ id: "d3", label: "Disk 3", color: "chart-3" }]);
  });
});

describe("Schedule timeline: ticks", () => {
  it("ticks every hour of a Day, labels every 3 h, and marks midnight with the day", () => {
    const from = Date.parse("2026-12-07T01:30:00.000Z");
    const ticks = timelineTicks("day", from, from + DAY, "Europe/Warsaw");
    expect(ticks).toHaveLength(24);
    // 02:30 local is the start: the first tick is 03:00 local, 02:00 UTC.
    expect(ticks[0]).toEqual({ at: Date.parse("2026-12-07T02:00:00.000Z"), label: "03:00", strength: "major" });
    expect(ticks[1]).toEqual({ at: Date.parse("2026-12-07T03:00:00.000Z"), strength: "minor" });
    expect(ticks.find((tick) => tick.strength === "day")).toEqual({
      at: Date.parse("2026-12-07T23:00:00.000Z"),
      label: "Tue 8",
      strength: "day",
    });
    expect(ticks.filter((tick) => tick.label !== undefined).map((tick) => tick.label)).toEqual([
      "03:00",
      "06:00",
      "09:00",
      "12:00",
      "15:00",
      "18:00",
      "21:00",
      "Tue 8",
    ]);
  });

  it("follows the clock on the day the clocks go forward: 23 hours, no 02:00", () => {
    const midnight = Date.parse("2026-03-28T23:00:00.000Z");
    const next = Date.parse("2026-03-29T22:00:00.000Z");
    const ticks = timelineTicks("day", midnight, next, "Europe/Warsaw");
    expect(ticks).toHaveLength(24);
    expect(ticks[0]).toEqual({ at: midnight, label: "Sun 29", strength: "day" });
    expect(ticks.at(-1)).toEqual({ at: next, label: "Mon 30", strength: "day" });
    expect(ticks.find((tick) => tick.label === "03:00")?.at).toBe(Date.parse("2026-03-29T01:00:00.000Z"));
    // 01:00 local is followed by 03:00 local, an hour later.
    expect(ticks[1]).toEqual({ at: Date.parse("2026-03-29T00:00:00.000Z"), strength: "minor" });
    expect(ticks[2]?.at).toBe(Date.parse("2026-03-29T01:00:00.000Z"));
  });

  it("puts a Week's day ticks on each local midnight, 25 hours apart when the clocks go back, and noon between", () => {
    const from = Date.parse("2026-10-24T00:00:00.000Z");
    const ticks = timelineTicks("week", from, from + 7 * DAY, "Europe/Warsaw");
    const days = ticks.filter((tick) => tick.strength === "day");
    expect(days.map((tick) => tick.label)).toEqual(["Sun 25", "Mon 26", "Tue 27", "Wed 28", "Thu 29", "Fri 30", "Sat 31"]);
    expect(days[0]?.at).toBe(Date.parse("2026-10-24T22:00:00.000Z"));
    expect(days[1]?.at).toBe(Date.parse("2026-10-25T23:00:00.000Z"));
    expect((days[1]?.at ?? 0) - (days[0]?.at ?? 0)).toBe(25 * HOUR);
    const noons = ticks.filter((tick) => tick.strength === "minor");
    expect(noons[0]).toEqual({ at: Date.parse("2026-10-24T10:00:00.000Z"), strength: "minor" });
    expect(noons[1]?.at).toBe(Date.parse("2026-10-25T11:00:00.000Z"));
    expect(ticks.every((tick) => tick.strength !== "major")).toBe(true);
  });
});

const disksAnswer = () => Response.json({ disks: [summaryOf(makeDisk()), summaryOf(makeDisk({ id: "d2", label: "Archive" }))] });
const noJobs = () => Response.json({ jobs: [] });
const timelineAround = (overrides: Partial<ScheduleTimelineData> = {}) => {
  const now = Date.now();
  return timelineOf({
    timeZone: TEST_TIME_ZONE,
    from: new Date(now - 12 * HOUR).toISOString(),
    to: new Date(now + 12 * HOUR).toISOString(),
    ...overrides,
  });
};

function renderCard(props: Partial<Parameters<typeof ScheduleTimeline>[0]> = {}) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <ScheduleTimeline defaultWindow="day" {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return screen.getByRole("region", { name: "Schedule" });
}

describe("Schedule card", () => {
  it("shows loading inside the card, with its title and window switch", () => {
    mockApi({
      "GET /api/disks": disksAnswer,
      "GET /api/jobs": noJobs,
      "GET /api/schedules/timeline": () => new Promise<Response>(() => undefined),
    });
    const card = renderCard();
    expect(within(card).getByText("Loading the schedule…")).toBeTruthy();
    expect(within(card).getByRole("radiogroup", { name: "Window" })).toBeTruthy();
    expect(within(card).getByRole("radio", { name: "Day" }).getAttribute("aria-checked")).toBe("true");
  });

  it("shows an error with Try again, which asks again", async () => {
    let answers = 0;
    mockApi({
      "GET /api/disks": disksAnswer,
      "GET /api/jobs": noJobs,
      "GET /api/schedules/timeline": () =>
        ++answers === 1
          ? Response.json({ code: "internal", message: "The database is busy." }, { status: 500 })
          : Response.json(timelineAround({ scheduled: [scheduled({ at: new Date(Date.now() + HOUR).toISOString() })] })),
    });
    const card = renderCard();
    expect(await within(card).findByText("Couldn't load the schedule")).toBeTruthy();
    expect(within(card).getByText("The database is busy.")).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Try again" }));
    expect(await within(card).findByRole("figure", { name: "Schedule" })).toBeTruthy();
    expect(answers).toBe(2);
  });

  it("says when nothing is in the window, linking to Sync jobs only when asked to", async () => {
    mockApi({
      "GET /api/disks": disksAnswer,
      "GET /api/jobs": noJobs,
      "GET /api/schedules/timeline": () => Response.json(timelineAround()),
    });
    const card = renderCard({ showSyncJobsLink: true });
    expect(await within(card).findByText(/No scheduled runs in this window/)).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Sync jobs" }).getAttribute("href")).toBe("/jobs");
    expect(within(card).queryByRole("list", { name: "Legend" })).toBeNull();
  });

  it("leaves out the Sync jobs link by default", async () => {
    mockApi({
      "GET /api/disks": disksAnswer,
      "GET /api/jobs": noJobs,
      "GET /api/schedules/timeline": () => Response.json(timelineAround()),
    });
    const card = renderCard();
    expect(await within(card).findByText(/No scheduled runs in this window/)).toBeTruthy();
    expect(within(card).queryByRole("link", { name: "Sync jobs" })).toBeNull();
  });

  it("draws a lane per disk with the legend, in the host's time zone, and asks for a week on Week", async () => {
    const calls = mockApi({
      "GET /api/disks": disksAnswer,
      "GET /api/jobs": noJobs,
      "GET /api/schedules/timeline": () =>
        Response.json(timelineAround({ scheduled: [scheduled({ at: new Date(Date.now() + HOUR).toISOString() })] })),
    });
    const card = renderCard();
    const chart = await within(card).findByRole("figure", { name: "Schedule" });
    expect(within(card).getByText(`Times in ${TEST_TIME_ZONE}`)).toBeTruthy();
    expect(within(chart).getByRole("link", { name: "Backup A" }).getAttribute("href")).toBe("/disks/d1");
    expect(within(chart).getByRole("link", { name: "Archive" })).toBeTruthy();
    expect(
      within(chart)
        .getByRole("link", { name: /^Photos, / })
        .getAttribute("href"),
    ).toBe("/jobs/j1");
    expect(within(card).getByRole("list", { name: "Legend" })).toBeTruthy();

    fireEvent.click(within(card).getByRole("radio", { name: "Week" }));
    await waitFor(() => {
      const week = calls
        .map((call) => new URL(call.url, "http://localhost"))
        .find(
          (url) =>
            url.pathname === "/api/schedules/timeline" &&
            Date.parse(url.searchParams.get("to") ?? "") - Date.parse(url.searchParams.get("from") ?? "") === 7 * DAY,
        );
      expect(week).toBeDefined();
    });
  });
});
