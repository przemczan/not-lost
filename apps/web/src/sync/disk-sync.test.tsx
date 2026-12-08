import type { DiskDetail, JobDetail, RunSummary } from "@notlost/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  installEventSource,
  makeDisk,
  makePoolDetail,
  mockApi,
  MockEventSource,
  noUnseen,
  renderApp,
  signedIn,
  summaryOf,
} from "../../test/index.ts";
import { formatTime } from "../ui/index.ts";
import {
  makeEndedRun,
  makeJob,
  makeQueue,
  makeRun,
  makeRunPage,
  makeScheduledRun,
  makeScheduleTimeline,
  summaryOfJob,
} from "./test-helpers.ts";

type Answers = Parameters<typeof mockApi>[0];

const awakeDisk = makeDisk({ state: { power: "awake", poolImported: true } });
const running = makeRun({
  progress: { bytes: 1_500_000_000, percent: 40, bytesPerSecond: 25_000_000, files: 320, deleted: 2, currentFile: "IMG_1.jpg" },
});
const queuedMusic = makeRun({ id: "r2", jobId: "j2", jobName: "Music", status: "queued", step: "queued", startedAt: null });
const queuedDocs = makeRun({ id: "r3", jobId: "j3", jobName: "Documents", status: "queued", step: "queued", startedAt: null });

function api(extra: Answers = {}, disk: DiskDetail = awakeDisk) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/pools/p1": () => Response.json(makePoolDetail()),
    "GET /api/pools/p1/status": () => Response.json({ status: null }),
    "GET /api/disks": () => Response.json({ disks: [summaryOf(makeDisk({ id: "d0", label: "Archive" })), summaryOf(disk)] }),
    "GET /api/disks/d1": () => Response.json(disk),
    "GET /api/disks/d1/queue": () => Response.json(makeQueue()),
    "GET /api/runs": () => Response.json(makeRunPage()),
    "GET /api/schedules/timeline": () => Response.json(makeScheduleTimeline({ scheduled: [makeScheduledRun()] })),
    ...extra,
  });
}

const jobs =
  (...list: JobDetail[]) =>
  () =>
    Response.json({ jobs: list.map(summaryOfJob) });

const runsOf =
  (...runs: RunSummary[]) =>
  () =>
    Response.json(makeRunPage(runs));

describe("Disk › Overview: Queue", () => {
  beforeEach(installEventSource);

  it("shows the run in progress with its progress, then the queued runs in order", async () => {
    api({ "GET /api/disks/d1/queue": () => Response.json(makeQueue({ running, queued: [queuedMusic, queuedDocs] })) });
    renderApp("/disks/d1");

    const queue = within(await screen.findByRole("region", { name: "Queue" }));
    expect(await queue.findByRole("link", { name: "Photos" })).toBeTruthy();
    expect(queue.getByRole("link", { name: "Photos" }).getAttribute("href")).toBe("/runs/r1");
    expect(queue.getByText("Running")).toBeTruthy();
    expect(queue.getByRole("progressbar", { name: "Copying" })).toBeTruthy();
    expect(queue.getByText("IMG_1.jpg")).toBeTruthy();

    const queued = within(screen.getByRole("list", { name: "Queued runs" }));
    expect(queued.getAllByRole("link").map((link) => link.textContent)).toEqual(["Music", "Documents"]);
    expect(queued.getByRole("link", { name: "Music" }).getAttribute("href")).toBe("/runs/r2");
    expect(screen.getByRole("button", { name: "Cancel run of Photos" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel run of Documents" })).toBeTruthy();
  });

  it("asks before cancelling a queued run, then cancels it", async () => {
    const calls = api({
      "GET /api/disks/d1/queue": () => Response.json(makeQueue({ queued: [queuedMusic] })),
      "POST /api/runs/r2/cancel": () => new Response(null, { status: 202 }),
    });
    renderApp("/disks/d1");

    fireEvent.click(await screen.findByRole("button", { name: "Cancel run of Music" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Cancel the run of Music?")).toBeTruthy();
    expect(dialog.textContent).toContain("It leaves the queue and doesn't run.");
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel run" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/runs/r2/cancel")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says why a cancel was refused", async () => {
    api({
      "GET /api/disks/d1/queue": () => Response.json(makeQueue({ running })),
      "POST /api/runs/r1/cancel": () => Response.json({ code: "finishing", message: "Finishing." }, { status: 409 }),
    });
    renderApp("/disks/d1");
    fireEvent.click(await screen.findByRole("button", { name: "Cancel run of Photos" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel run" }));
    expect(await screen.findByText("The run is finishing, so it can't be cancelled now.")).toBeTruthy();
  });

  it("says when nothing is queued or running", async () => {
    api();
    renderApp("/disks/d1");
    expect(await screen.findByText("Nothing is queued or running.")).toBeTruthy();
  });

  it("follows the runs stream: a run that starts moves from queued to running", async () => {
    api({ "GET /api/disks/d1/queue": () => Response.json(makeQueue({ queued: [queuedMusic] })) });
    renderApp("/disks/d1");
    await screen.findByRole("list", { name: "Queued runs" });

    const started = { ...queuedMusic, status: "running" as const, step: "mounting" as const, startedAt: "2026-12-07T10:01:00.000Z" };
    act(() => MockEventSource.at("/api/runs/events").emit("run.state", { type: "run.state", run: started }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Queued runs" })).toBeNull());
    expect(screen.getByText("Mounting share")).toBeTruthy();
  });

  it("shows the queue's error with Try again", async () => {
    api({ "GET /api/disks/d1/queue": () => Response.json({ code: "internal", message: "The database is busy." }, { status: 500 }) });
    renderApp("/disks/d1");
    expect(await screen.findByText("Couldn't load the queue")).toBeTruthy();
    expect(screen.getByText("The database is busy.")).toBeTruthy();
  });
});

describe("Disk › Overview: Recent runs", () => {
  beforeEach(installEventSource);

  it("shows the disk's newest runs with the New badge of a notice", async () => {
    const failed = makeEndedRun({ id: "r4", status: "failed", notice: true, error: { code: "failed", message: "x" } });
    const many = Array.from({ length: 7 }, (_, index) => makeEndedRun({ id: `r${10 + index}` }));
    const calls = api({ "GET /api/runs": runsOf(failed, ...many) });
    renderApp("/disks/d1");

    const table = await screen.findByRole("table", { name: "Recent runs" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(5);
    expect(within(rows[0] ?? table).getByText("Failed")).toBeTruthy();
    expect(within(rows[0] ?? table).getByText("New")).toBeTruthy();
    expect(
      within(rows[0] ?? table)
        .getAllByRole("link")[0]
        ?.getAttribute("href"),
    ).toBe("/runs/r4");
    expect(calls.some((call) => call.url === "/api/runs?filter=all&diskId=d1&page=1")).toBe(true);
  });

  it("says when the disk has no runs yet", async () => {
    api();
    renderApp("/disks/d1");
    expect(await screen.findByText("No runs to this disk yet.")).toBeTruthy();
  });
});

describe("Pool › Sync jobs", () => {
  beforeEach(installEventSource);

  it("lists the pool's jobs with their last run, status and actions", async () => {
    const failed = makeEndedRun({ status: "failed", notice: true, error: { code: "failed", message: "x" } });
    const calls = api({ "GET /api/jobs": jobs(makeJob({ lastRun: failed }), makeJob({ id: "j2", name: "Music", activeRun: makeRun() })) });
    renderApp("/pools/p1/jobs");

    const table = await screen.findByRole("table", { name: "Sync jobs to this pool" });
    expect(calls.some((call) => call.url === "/api/jobs?poolId=p1")).toBe(true);
    expect(within(table).getByRole("link", { name: "Photos" }).getAttribute("href")).toBe("/jobs/j1");
    expect(within(table).getByText("Failed")).toBeTruthy();
    expect(within(table).getByText("New")).toBeTruthy();
    expect(within(table).getByText("Running")).toBeTruthy();
    expect(within(table).getByRole("button", { name: "Run Music now" })).toBeTruthy();
  });

  it("disables Run now while the pool is open read-only, saying why", async () => {
    api({
      "GET /api/pools/p1": () => Response.json(makePoolDetail({ state: "imported", readOnly: { otherDiskFound: false } })),
      "GET /api/jobs": jobs(makeJob()),
    });
    renderApp("/pools/p1/jobs");

    const table = within(await screen.findByRole("table", { name: "Sync jobs to this pool" }));
    expect(table.getByRole<HTMLButtonElement>("button", { name: "Run Photos now" }).disabled).toBe(true);
    expect(table.getByRole("tooltip", { hidden: true }).textContent).toBe("The pool is open read-only");
  });

  it("shows the pool's Schedule above its jobs: one lane, without lane labels, on Week", async () => {
    const calls = api({ "GET /api/jobs": jobs(makeJob()) });
    renderApp("/pools/p1/jobs");

    const card = await screen.findByRole("region", { name: "Schedule" });
    const chart = await within(card).findByRole("figure", { name: "Schedule" });
    expect(within(card).getByRole("radio", { name: "Week" }).getAttribute("aria-checked")).toBe("true");
    expect(calls.find((call) => call.url.startsWith("/api/schedules/timeline?"))?.url).toContain("poolId=p1");
    expect(
      within(chart)
        .getAllByRole("list")
        .map((lane) => lane.getAttribute("aria-label")),
    ).toEqual(["tank"]);
    expect(within(chart).queryByRole("link", { name: "Backup A" })).toBeNull();
    expect(within(chart).getByRole("link", { name: /^Photos, / })).toBeTruthy();
  });

  it("shows each job's schedule and next run", async () => {
    const nextRunAt = "2026-12-08T01:00:00.000Z";
    api({
      "GET /api/jobs": jobs(
        makeJob({ schedule: { kind: "daily", time: "02:00" }, nextRunAt }),
        makeJob({ id: "j2", name: "Music", schedule: { kind: "monthly", day: 1, time: "04:30" }, enabled: false }),
      ),
    });
    renderApp("/pools/p1/jobs");

    const table = await screen.findByRole("table", { name: "Sync jobs to this pool" });
    const [photos, music] = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row));
    expect(photos?.getByText("Daily at 02:00")).toBeTruthy();
    expect(photos?.getByText(formatTime(nextRunAt))).toBeTruthy();
    expect(music?.getByText("Monthly on day 1 at 04:30")).toBeTruthy();
    // Music has no last run and, disabled, no next run.
    expect(music?.getAllByText("—")).toHaveLength(2);
  });

  it("leads to Create sync job for this pool", async () => {
    api({ "GET /api/jobs": jobs(makeJob()) });
    const router = renderApp("/pools/p1/jobs");
    await screen.findByRole("table");
    fireEvent.click(screen.getByRole("button", { name: "New sync job" }));
    await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe("/jobs/new?poolId=p1"));
  });

  it("offers New sync job when the pool has no jobs", async () => {
    api({ "GET /api/jobs": jobs() });
    const router = renderApp("/pools/p1/jobs");
    expect(await screen.findByText("No sync jobs to this pool yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New sync job" }));
    await waitFor(() => expect(router.state.location.search).toBe("?poolId=p1"));
  });

  it("shows loading, then an error with Try again", async () => {
    let answers = 0;
    let release: ((response: Response) => void) | undefined;
    api({
      "GET /api/jobs": () =>
        ++answers === 1
          ? new Promise<Response>((resolve) => {
              release = resolve;
            })
          : jobs(makeJob())(),
    });
    renderApp("/pools/p1/jobs");
    expect(await screen.findByText("Loading sync jobs…")).toBeTruthy();
    act(() => release?.(Response.json({ code: "internal", message: "The database is busy." }, { status: 500 })));
    expect(await screen.findByText("The database is busy.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table")).toBeTruthy();
  });
});

describe("Disks: Queue, Last run and Next run", () => {
  beforeEach(installEventSource);

  it("shows each disk's queue and its newest ended run", async () => {
    const other = makeDisk({ id: "d2", label: "Backup B" });
    const failed = makeEndedRun({ id: "r5", status: "failed", notice: true, error: { code: "failed", message: "x" } });
    mockApi({
      "GET /api/session": signedIn,
      "GET /api/notices/summary": noUnseen,
      "GET /api/disks": () =>
        Response.json({
          disks: [awakeDisk, other].map(({ id, label, model, poolName, state, pools }) => ({ id, label, model, poolName, state, pools })),
        }),
      "GET /api/disks/d1/queue": () => Response.json(makeQueue({ running, queued: [queuedMusic, queuedDocs] })),
      "GET /api/disks/d2/queue": () => Response.json(makeQueue()),
      "GET /api/runs?filter=all&diskId=d1&page=1": runsOf(running, failed),
      "GET /api/runs?filter=all&diskId=d2&page=1": runsOf(),
    });
    renderApp("/disks");

    const table = await screen.findByRole("table", { name: "Disks" });
    const [first, second] = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row));
    expect(await first?.findByText("2 queued")).toBeTruthy();
    expect(first?.getByText("Running")).toBeTruthy();
    expect(await first?.findByText("Failed")).toBeTruthy();
    expect(first?.getByText("New")).toBeTruthy();
    expect(first?.getAllByRole("link").some((link) => link.getAttribute("href") === "/runs/r5")).toBe(true);
    expect(await second?.findByText("Empty")).toBeTruthy();
  });

  it("shows each disk's soonest scheduled run, from one request for every disk", async () => {
    const soon = "2026-12-08T01:00:00.000Z";
    const later = "2026-12-09T01:00:00.000Z";
    const other = makeDisk({ id: "d2", label: "Backup B" });
    const third = makeDisk({ id: "d3", label: "Backup C" });
    const calls = mockApi({
      "GET /api/session": signedIn,
      "GET /api/notices/summary": noUnseen,
      "GET /api/disks": () =>
        Response.json({
          disks: [awakeDisk, other, third].map(({ id, label, model, poolName, state, pools }) => ({
            id,
            label,
            model,
            poolName,
            state,
            pools,
          })),
        }),
      "GET /api/schedules/upcoming": () =>
        Response.json({
          timeZone: "UTC",
          runs: [
            { jobId: "j2", jobName: "Music", poolId: "p2", diskIds: ["d2"], at: soon },
            { jobId: "j1", jobName: "Photos", poolId: "p1", diskIds: ["d1"], at: later },
            { jobId: "j3", jobName: "Videos", poolId: "p2", diskIds: ["d2"], at: "2026-12-10T01:00:00.000Z" },
          ],
        }),
    });
    renderApp("/disks");

    const table = await screen.findByRole("table", { name: "Disks" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((header) => header.textContent);
    const nextRun = (row: number) =>
      within(table).getAllByRole("row")[row]?.querySelectorAll("td")[headers.indexOf("Next run")]?.textContent;
    await waitFor(() => expect(nextRun(1)).toBe(formatTime(later)));
    expect(nextRun(2)).toBe(formatTime(soon));
    expect(nextRun(3)).toBe("—");
    expect(calls.filter((call) => call.url.startsWith("/api/schedules/upcoming")).map((call) => call.url)).toEqual([
      "/api/schedules/upcoming?limit=100",
    ]);
  });
});
