import type { JobDetail, RunSummary } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, makeDisk, mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { formatTime } from "../ui/index.ts";
import { makeEndedRun, makeJob, makeRun, makeRunPage } from "./test-helpers.ts";

type Answers = Parameters<typeof mockApi>[0];

function api(job: JobDetail, runs: RunSummary[] = [], extra: Answers = {}) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/jobs/j1": () => Response.json(job),
    "GET /api/runs": () => Response.json(makeRunPage(runs)),
    ...extra,
  });
}

/** The value beside a label in the job's details. */
function detail(label: string): string | null | undefined {
  return screen.getByText(label, { selector: "dt" }).nextElementSibling?.textContent;
}

async function openRunNow() {
  fireEvent.click(await screen.findByRole("button", { name: "Run now" }));
  return screen.findByRole("dialog");
}

describe("Job", () => {
  beforeEach(installEventSource);

  it("shows the job's details and its runs", async () => {
    const run = makeEndedRun();
    const calls = api(makeJob({ sourceSubpath: "2024", excludes: ["*.tmp", ".DS_Store"], lastRun: run }), [run]);
    renderApp("/jobs/j1");

    expect(await screen.findByRole("heading", { name: "Photos" })).toBeTruthy();
    // The badge, and the label in the details.
    expect(screen.getAllByText("Enabled")).toHaveLength(2);
    const table = await screen.findByRole("table");
    expect(within(table).getAllByRole("link")[0]?.getAttribute("href")).toBe("/runs/r0");
    expect(within(table).getByText("Succeeded")).toBeTruthy();
    expect(within(table).getByText("1,204 files · 3.2 GB")).toBeTruthy();
    expect(within(table).getByText("4 min 55 s")).toBeTruthy();
    expect(calls.some((call) => call.url.startsWith("/api/runs?") && call.url.includes("jobId=j1"))).toBe(true);

    expect(screen.getByText("//nas/photos/2024")).toBeTruthy();
    expect(screen.getByText("photos")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Backup A" }).getAttribute("href")).toBe("/disks/d1");
    expect(screen.getByText(/\*\.tmp/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Run in progress")).toBeNull();
  });

  it.each([
    [true, "On"],
    [false, "Off"],
  ])("shows whether automatic snapshots are on: %s", async (automaticSnapshots, text) => {
    api(makeJob({ automaticSnapshots }));
    renderApp("/jobs/j1");

    const label = await screen.findByText("Automatic snapshots");
    expect(label.nextElementSibling?.textContent).toBe(text);
  });

  it("says when the job has no runs yet", async () => {
    api(makeJob());
    renderApp("/jobs/j1");
    expect(await screen.findByText("No runs yet")).toBeTruthy();
  });

  it("shows the notice of an unseen failed run, marks it seen and loads the notices again", async () => {
    const run = makeEndedRun({ status: "failed", notice: true, error: { code: "share-mount-failed", message: "mount error 13" } });
    const calls = api(makeJob({ lastRun: run }), [run], { "POST /api/runs/r0/seen": () => new Response(null, { status: 204 }) });
    renderApp("/jobs/j1");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Photos failed");
    expect(alert.textContent).toContain("The share couldn't be mounted.");
    const noticeLoads = calls.filter((call) => call.url === "/api/notices/summary").length;
    fireEvent.click(within(alert).getByRole("button", { name: "Mark seen" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/runs/r0/seen")).toBe(true));
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/notices/summary").length).toBeGreaterThan(noticeLoads));
  });

  it("says when Mark seen fails", async () => {
    const run = makeEndedRun({ status: "failed", notice: true, error: { code: "interrupted", message: "Restart." } });
    api(makeJob({ lastRun: run }), [run], {
      "POST /api/runs/r0/seen": () => Response.json({ code: "not-found", message: "No such run." }, { status: 404 }),
    });
    renderApp("/jobs/j1");
    fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "Mark seen" }));
    expect(await screen.findByText("Couldn't mark the run seen")).toBeTruthy();
    expect(screen.getByText("No such run.")).toBeTruthy();
  });

  it("offers Run again on a failed run's notice", async () => {
    const run = makeEndedRun({ status: "failed", notice: true, error: { code: "interrupted", message: "Restart." } });
    api(makeJob({ lastRun: run }), [run]);
    renderApp("/jobs/j1");
    fireEvent.click(await screen.findByRole("button", { name: "Run again" }));
    expect(within(await screen.findByRole("dialog")).getByText("Run Photos?")).toBeTruthy();
  });

  it("shows a warning notice without Run again", async () => {
    const run = makeEndedRun({ notice: true, warning: { code: "files-vanished", message: "Vanished." } });
    api(makeJob({ lastRun: run }), [run]);
    renderApp("/jobs/j1");
    expect(await screen.findByText("Photos succeeded with a warning")).toBeTruthy();
    expect(screen.getByText(/Some files vanished/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });

  it("shows the run in progress with its progress and a link to it", async () => {
    const running = makeRun({
      progress: { bytes: 2_000_000, percent: 5, bytesPerSecond: 1_000_000, files: 12, deleted: 1, currentFile: "img/a.jpg" },
    });
    api(makeJob({ activeRun: running }), [running]);
    renderApp("/jobs/j1");

    expect(await screen.findByText("Run in progress")).toBeTruthy();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.getByText("img/a.jpg")).toBeTruthy();
    expect(screen.getByText("1.0 MB/s")).toBeTruthy();
    const links = screen.getAllByRole("link", { name: "Open run" });
    expect(links[0]?.getAttribute("href")).toBe("/runs/r1");
  });

  it("shows the job's schedule and its next run", async () => {
    const nextRunAt = "2026-12-10T01:00:00.000Z";
    api(makeJob({ schedule: { kind: "weekly", weekdays: [1, 4], time: "02:00" }, nextRunAt }));
    renderApp("/jobs/j1");
    await screen.findByRole("heading", { name: "Photos" });
    expect(detail("Schedule")).toBe("Mon, Thu at 02:00");
    expect(detail("Next run")).toBe(formatTime(nextRunAt));
  });

  it("shows None and no next run for a job without a schedule", async () => {
    api(makeJob());
    renderApp("/jobs/j1");
    await screen.findByRole("heading", { name: "Photos" });
    expect(detail("Schedule")).toBe("None");
    expect(detail("Next run")).toBe("—");
  });

  it("says a disabled job's schedule doesn't run", async () => {
    api(makeJob({ enabled: false, schedule: { kind: "daily", time: "02:00" }, nextRunAt: null }));
    renderApp("/jobs/j1");
    await screen.findByRole("heading", { name: "Photos" });
    expect(detail("Schedule")).toBe("Daily at 02:00");
    expect(detail("Next run")).toBe("Not scheduled while disabled");
  });

  it("says when the job is disabled", async () => {
    api(makeJob({ enabled: false }));
    renderApp("/jobs/j1");
    expect(await screen.findByText("This job is disabled")).toBeTruthy();
    expect(screen.getByText("Disabled")).toBeTruthy();
  });

  it("keeps a header while loading", async () => {
    api(makeJob(), [], { "GET /api/jobs/j1": () => new Promise<Response>(() => undefined) });
    renderApp("/jobs/j1");
    expect(await screen.findByText("Loading sync job…")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Sync job" })).toBeTruthy();
  });

  it("shows an error and loads again on Try again", async () => {
    let answers = 0;
    api(makeJob(), [], {
      "GET /api/jobs/j1": () =>
        ++answers === 1 ? Response.json({ code: "not-found", message: "No such sync job." }, { status: 404 }) : Response.json(makeJob()),
    });
    renderApp("/jobs/j1");
    expect(await screen.findByText("No such sync job.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Photos" })).toBeTruthy();
  });

  it("goes to Edit sync job", async () => {
    api(makeJob());
    const router = renderApp("/jobs/j1");
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/j1/edit"));
  });

  it("deletes the job after asking, and goes back to Sync jobs", async () => {
    api(makeJob(), [], {
      "DELETE /api/jobs/j1": () => new Response(null, { status: 204 }),
      "GET /api/jobs": () => Response.json({ jobs: [] }),
    });
    const router = renderApp("/jobs/j1");
    fireEvent.click(await screen.findByRole("button", { name: "Actions for Photos" }));
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("recorded in the audit log");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete job" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs"));
  });
});

describe("Job › Run now", () => {
  beforeEach(installEventSource);

  it("says the disk wakes first when it is asleep, and starts with the ticks", async () => {
    const calls = api(makeJob(), [], {
      "GET /api/disks/d1": () => Response.json(makeDisk({ state: { power: "asleep" } })),
      "POST /api/jobs/j1/runs": () => Response.json({ runId: "r9" }, { status: 202 }),
    });
    const router = renderApp("/jobs/j1");
    const dialog = await openRunNow();
    expect(await within(dialog).findByText("The disk wakes first, then the run starts.")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Dry run/ }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Keep the disk awake/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Start dry run" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/r9"));
    expect(calls.find((call) => call.method === "POST")?.body).toBe(JSON.stringify({ dryRun: true, keepAwake: true }));
  });

  it("doesn't say the disk wakes when it is awake", async () => {
    api(makeJob(), [], { "GET /api/disks/d1": () => Response.json(makeDisk({ state: { power: "awake", poolImported: true } })) });
    renderApp("/jobs/j1");
    const dialog = await openRunNow();
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Run now" })).toBeTruthy());
    expect(within(dialog).queryByText(/wakes first/)).toBeNull();
  });

  it("refuses while the job has a run, and opens it", async () => {
    const calls = api(makeJob({ activeRun: makeRun({ id: "r4", status: "queued", step: "queued" }) }));
    const router = renderApp("/jobs/j1");
    const dialog = await openRunNow();
    expect(within(dialog).getByText("This job is already queued or running")).toBeTruthy();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Open run" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/r4"));
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("refuses when the server answers already-active, and opens that run", async () => {
    api(makeJob(), [], {
      "POST /api/jobs/j1/runs": () =>
        Response.json({ code: "already-active", message: "The job is already queued or running.", runId: "r7" }, { status: 409 }),
    });
    const router = renderApp("/jobs/j1");
    const dialog = await openRunNow();
    fireEvent.click(within(dialog).getByRole("button", { name: "Run now" }));
    expect(await screen.findByText("This job is already queued or running")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Open run" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/r7"));
  });

  it("says why a start failed otherwise", async () => {
    api(makeJob(), [], {
      "POST /api/jobs/j1/runs": () => Response.json({ code: "helper-unavailable", message: "The helper is not running." }, { status: 503 }),
    });
    renderApp("/jobs/j1");
    const dialog = await openRunNow();
    fireEvent.click(within(dialog).getByRole("button", { name: "Run now" }));
    expect(await within(dialog).findByText("The helper is not running.")).toBeTruthy();
  });
});
