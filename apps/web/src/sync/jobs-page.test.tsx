import type { JobDetail } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, makeDisk, mockApi, noUnseen, renderApp, signedIn, summaryOf } from "../../test/index.ts";
import { formatTime } from "../ui/index.ts";
import { makeEndedRun, makeJob, makeRun, makeScheduledRun, makeScheduleTimeline, summaryOfJob } from "./test-helpers.ts";

const disks = [makeDisk(), makeDisk({ id: "d2", label: "Archive" })];

const base = {
  "GET /api/session": signedIn,
  "GET /api/notices/summary": noUnseen,
  "GET /api/disks": () => Response.json({ disks: disks.map(summaryOf) }),
  "GET /api/schedules/timeline": () => Response.json(makeScheduleTimeline({ scheduled: [makeScheduledRun()] })),
};

const list =
  (...jobs: JobDetail[]) =>
  () =>
    Response.json({ jobs: jobs.map(summaryOfJob) });

async function openMenu(name = "Photos") {
  fireEvent.click(await screen.findByRole("button", { name: `Actions for ${name}` }));
}

describe("Sync jobs", () => {
  beforeEach(installEventSource);

  it("lists the jobs with their share, disk, folder, schedule, last run and status", async () => {
    const failed = makeJob({
      sourceSubpath: "2024",
      lastRun: makeEndedRun({ status: "failed", notice: true, error: { code: "source-empty", message: "Empty." } }),
    });
    const disabled = makeJob({ id: "j2", name: "Music", address: "//nas/music", destinationPath: "music", enabled: false });
    mockApi({ ...base, "GET /api/jobs": list(failed, disabled) });
    renderApp("/jobs");

    const table = await screen.findByRole("table");
    expect(within(table).getByRole("link", { name: "Photos" }).getAttribute("href")).toBe("/jobs/j1");
    expect(within(table).getByText("//nas/photos/2024")).toBeTruthy();
    expect(within(table).getAllByRole("link", { name: "Backup A" })[0]?.getAttribute("href")).toBe("/disks/d1");
    expect(within(table).getByText("music")).toBeTruthy();
    expect(within(table).getAllByText("None")).toHaveLength(2);
    expect(within(table).getByText("Failed")).toBeTruthy();
    expect(within(table).getByText("New")).toBeTruthy();
    expect(within(table).getByText("Enabled")).toBeTruthy();
    expect(within(table).getByText("Disabled")).toBeTruthy();
    // Music's last run and both next runs.
    expect(within(table).getAllByText("—")).toHaveLength(3);
  });

  it("shows each job's schedule and next run", async () => {
    const nextRunAt = "2026-12-08T01:00:00.000Z";
    const daily = makeJob({ schedule: { kind: "daily", time: "02:00" }, nextRunAt });
    const weekly = makeJob({ id: "j2", name: "Music", schedule: { kind: "weekly", weekdays: [1, 4], time: "02:00" }, enabled: false });
    const monthly = makeJob({ id: "j3", name: "Documents", schedule: { kind: "monthly", day: 15, time: "02:00" } });
    mockApi({ ...base, "GET /api/jobs": list(daily, weekly, monthly, makeJob({ id: "j4", name: "Videos" })) });
    renderApp("/jobs");

    const table = await screen.findByRole("table");
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((header) => header.textContent);
    const cell = (row: number, header: string) =>
      within(table).getAllByRole("row")[row]?.querySelectorAll("td")[headers.indexOf(header)]?.textContent;
    expect([1, 2, 3, 4].map((row) => cell(row, "Schedule"))).toEqual([
      "Daily at 02:00",
      "Mon, Thu at 02:00",
      "Monthly on day 15 at 02:00",
      "None",
    ]);
    expect([1, 2, 3, 4].map((row) => cell(row, "Next run"))).toEqual([formatTime(nextRunAt), "—", "—", "—"]);
  });

  it("shows the Schedule of every disk above the table, on Week", async () => {
    const calls = mockApi({ ...base, "GET /api/jobs": list(makeJob()) });
    renderApp("/jobs");

    const card = await screen.findByRole("region", { name: "Schedule" });
    const chart = await within(card).findByRole("figure", { name: "Schedule" });
    expect(within(card).getByRole("radio", { name: "Week" }).getAttribute("aria-checked")).toBe("true");
    expect(within(chart).getByRole("link", { name: "Backup A" })).toBeTruthy();
    expect(within(chart).getByRole("link", { name: "Archive" })).toBeTruthy();
    expect(
      within(chart)
        .getByRole("link", { name: /^Photos, / })
        .getAttribute("href"),
    ).toBe("/jobs/j1");
    const timeline = calls.find((call) => call.url.startsWith("/api/schedules/timeline?"));
    expect(timeline?.url).not.toContain("diskId");
    // Above the table.
    const table = screen.getByRole("table", { name: "Sync jobs" });
    expect(card.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the run in progress beside the status", async () => {
    mockApi({ ...base, "GET /api/jobs": list(makeJob({ activeRun: makeRun() })) });
    renderApp("/jobs");
    const table = await screen.findByRole("table");
    expect(within(table).getByText("Running")).toBeTruthy();
  });

  it("offers New sync job when there are no jobs", async () => {
    mockApi({ ...base, "GET /api/jobs": list() });
    const router = renderApp("/jobs");
    expect(await screen.findByText("No sync jobs yet")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    const buttons = screen.getAllByRole("button", { name: "New sync job" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1] ?? document.body);
    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs/new"));
  });

  it("keeps the header while loading", async () => {
    mockApi({ ...base, "GET /api/jobs": () => new Promise<Response>(() => undefined) });
    renderApp("/jobs");
    expect(await screen.findByText("Loading sync jobs…")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Sync jobs" })).toBeTruthy();
  });

  it("shows an error and loads again on Try again", async () => {
    let answers = 0;
    mockApi({
      ...base,
      "GET /api/jobs": () =>
        ++answers === 1 ? Response.json({ code: "internal", message: "The database is busy." }, { status: 500 }) : list(makeJob())(),
    });
    renderApp("/jobs");
    expect(await screen.findByText("The database is busy.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table")).toBeTruthy();
  });

  it("asks before Delete, says it goes to the audit log, deletes and loads the jobs and notices again", async () => {
    let deleted = false;
    const calls = mockApi({
      ...base,
      "GET /api/jobs": () => (deleted ? list()() : list(makeJob())()),
      "DELETE /api/jobs/j1": () => {
        deleted = true;
        return new Response(null, { status: 204 });
      },
    });
    renderApp("/jobs");
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Delete Photos?")).toBeTruthy();
    expect(dialog.textContent).toContain("audit log");
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);

    const noticeLoads = calls.filter((call) => call.url === "/api/notices/summary").length;
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete job" }));
    expect(await screen.findByText("No sync jobs yet")).toBeTruthy();
    const call = calls.find((item) => item.method === "DELETE");
    expect(call?.url).toBe("/api/jobs/j1");
    expect(call?.headers.get("X-NotLost-Request")).toBe("1");
    await waitFor(() => expect(calls.filter((item) => item.url === "/api/notices/summary").length).toBeGreaterThan(noticeLoads));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says why Delete failed and keeps the dialog open", async () => {
    mockApi({
      ...base,
      "GET /api/jobs": list(makeJob()),
      "DELETE /api/jobs/j1": () => Response.json({ code: "job-busy", message: "The job has a run in progress." }, { status: 409 }),
    });
    renderApp("/jobs");
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete job" }));
    expect(await screen.findByText("The job has a run in progress.")).toBeTruthy();
  });

  it("disables Delete while the job is busy", async () => {
    mockApi({ ...base, "GET /api/jobs": list(makeJob({ activeRun: makeRun({ status: "queued", step: "queued" }) })) });
    renderApp("/jobs");
    await openMenu();
    expect(screen.getByRole("menuitem", { name: "Delete" }).hasAttribute("disabled")).toBe(true);
  });

  it("disables and enables a job from the menu", async () => {
    const calls = mockApi({
      ...base,
      "GET /api/jobs": list(makeJob()),
      "PATCH /api/jobs/j1": () => Response.json(makeJob({ enabled: false })),
    });
    renderApp("/jobs");
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Disable" }));
    await waitFor(() => expect(calls.find((call) => call.method === "PATCH")?.body).toBe(JSON.stringify({ enabled: false })));
  });

  it("runs a job now from its row and opens the run", async () => {
    const calls = mockApi({
      ...base,
      "GET /api/jobs": list(makeJob()),
      "POST /api/jobs/j1/runs": () => Response.json({ runId: "r9" }, { status: 202 }),
    });
    const router = renderApp("/jobs");
    fireEvent.click(await screen.findByRole("button", { name: "Run Photos now" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Run now" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/r9"));
    expect(calls.find((call) => call.method === "POST")?.body).toBe(JSON.stringify({ dryRun: false, keepAwake: false }));
  });

  it("opens Run now with Dry run ticked from the menu", async () => {
    mockApi({ ...base, "GET /api/jobs": list(makeJob()) });
    renderApp("/jobs");
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Dry run" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole<HTMLInputElement>("checkbox", { name: /Dry run/ }).checked).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Start dry run" })).toBeTruthy();
  });
});
