import type { RunPage } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { makeEndedRun, makeRun, makeRunPage } from "./test-helpers.ts";

type Answers = Parameters<typeof mockApi>[0];

const base = { "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen };

function api(page: RunPage | (() => Response | Promise<Response>), extra: Answers = {}) {
  return mockApi({ ...base, "GET /api/runs": typeof page === "function" ? page : () => Response.json(page), ...extra });
}

const runCalls = (calls: ReturnType<typeof mockApi>) => calls.filter((call) => call.method === "GET" && call.url.startsWith("/api/runs?"));

describe("Run history", () => {
  beforeEach(installEventSource);

  it("lists the runs with their status, badges, job and disk, times, counts and notice", async () => {
    const failed = makeEndedRun({
      id: "r2",
      status: "failed",
      notice: true,
      error: { code: "share-mount-failed", message: "mount error 13" },
    });
    const dry = makeEndedRun({ id: "r3", dryRun: true, jobId: null, jobName: "Old music" });
    const running = makeRun();
    api({ ...makeRunPage([running, failed, dry]), counts: { all: 3, active: 1, failed: 1, skipped: 0, "dry-run": 1, notices: 1 } });
    renderApp("/runs");

    const table = await screen.findByRole("table");
    expect(screen.getByRole("heading", { name: "Run history" })).toBeTruthy();
    for (const header of ["Run", "Status", "Job", "Trigger", "Queued", "Started", "Duration", "Copied", "Deleted", "Notice"]) {
      expect(within(table).getByRole("columnheader", { name: header })).toBeTruthy();
    }
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);

    const [runningRow, failedRow, dryRow] = rows.map((row) => within(row));
    expect(runningRow?.getByText("Running")).toBeTruthy();
    expect(runningRow?.getByRole("link", { name: "Photos" }).getAttribute("href")).toBe("/jobs/j1");
    expect(runningRow?.getByRole("link", { name: "Backup A" }).getAttribute("href")).toBe("/disks/d1");

    expect(failedRow?.getByText("Failed")).toBeTruthy();
    expect(failedRow?.getByText("New")).toBeTruthy();
    expect(failedRow?.getByText(/The share couldn't be mounted/)).toBeTruthy();
    expect(failedRow?.getAllByRole("link")[0]?.getAttribute("href")).toBe("/runs/r2");
    expect(failedRow?.getByText("1,204 files · 3.2 GB")).toBeTruthy();
    expect(failedRow?.getByText("3 files")).toBeTruthy();
    expect(failedRow?.getByText("4 min 55 s")).toBeTruthy();
    expect(failedRow?.getByText("Manual")).toBeTruthy();

    // A deleted job keeps its name, without a link.
    expect(dryRow?.getByText("Dry run")).toBeTruthy();
    expect(dryRow?.getByText("Old music")).toBeTruthy();
    expect(dryRow?.getByText("Job deleted")).toBeTruthy();
    expect(dryRow?.queryByRole("link", { name: "Old music" })).toBeNull();
  });

  it("names the Disk of a destroyed Pool's run without a link", async () => {
    api(makeRunPage([makeEndedRun({ poolId: null, diskIds: [] })]));
    renderApp("/runs");

    const table = await screen.findByRole("table");
    const row = within(within(table).getAllByRole("row")[1]!);
    expect(row.getByText("Backup A")).toBeTruthy();
    expect(row.queryByRole("link", { name: "Backup A" })).toBeNull();
    expect(row.getByRole("link", { name: "Photos" }).getAttribute("href")).toBe("/jobs/j1");
  });

  it("shows each filter tag with its count and filters by the address", async () => {
    const calls = api({
      ...makeRunPage([makeEndedRun()]),
      counts: { all: 12, active: 1, failed: 4, skipped: 2, "dry-run": 3, notices: 6 },
    });
    const router = renderApp("/runs");

    await screen.findByRole("table");
    const failedTag = screen.getByRole("button", { name: /^Failed/ });
    expect(failedTag.textContent).toBe("Failed4");
    expect(screen.getByRole("button", { name: /^All/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: /^Running or queued/ }).textContent).toBe("Running or queued1");
    expect(screen.getByRole("button", { name: /^Skipped/ }).textContent).toBe("Skipped2");
    expect(screen.getByRole("button", { name: /^Dry runs/ }).textContent).toBe("Dry runs3");

    fireEvent.click(failedTag);
    await waitFor(() => expect(router.state.location.search).toBe("?filter=failed"));
    await waitFor(() => expect(runCalls(calls).some((call) => call.url === "/api/runs?filter=failed&page=1")).toBe(true));
    await waitFor(() => expect(screen.getByRole("button", { name: /^Failed/ }).getAttribute("aria-pressed")).toBe("true"));
  });

  it("reads the filter and page from the address", async () => {
    const calls = api({ ...makeRunPage([makeEndedRun({ status: "skipped", skipReason: "missed" })]), page: 2, pageCount: 2 });
    renderApp("/runs?filter=skipped&page=2");
    await screen.findByRole("table");
    expect(runCalls(calls)[0]?.url).toBe("/api/runs?filter=skipped&page=2");
    expect(screen.getByRole("button", { name: /^Skipped/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Page 2 of 2")).toBeTruthy();
  });

  it("pages with Previous and Next", async () => {
    const calls = api(() => {
      const last = runCalls(calls).at(-1)?.url ?? "";
      const page = last.includes("page=2") ? 2 : 1;
      return Response.json({ ...makeRunPage([makeEndedRun({ id: `r${page}` })]), page, pageCount: 3 });
    });
    const router = renderApp("/runs");

    const pages = await screen.findByRole("navigation", { name: "Run pages" });
    expect(within(pages).getByText("Page 1 of 3")).toBeTruthy();
    expect(within(pages).getByRole<HTMLButtonElement>("button", { name: "Previous" }).disabled).toBe(true);
    fireEvent.click(within(pages).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(router.state.location.search).toBe("?page=2"));
    expect(await screen.findByText("Page 2 of 3")).toBeTruthy();
    expect(runCalls(calls).at(-1)?.url).toBe("/api/runs?filter=all&page=2");

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("marks all seen and loads the notices again", async () => {
    const calls = api(makeRunPage([makeEndedRun({ status: "failed", notice: true, error: { code: "failed", message: "x" } })]), {
      "POST /api/runs/seen": () => new Response(null, { status: 204 }),
    });
    renderApp("/runs");
    await screen.findByRole("table");
    const noticeLoads = calls.filter((call) => call.url === "/api/notices/summary").length;

    fireEvent.click(screen.getByRole("button", { name: "Mark all seen" }));
    await waitFor(() => expect(calls.find((call) => call.method === "POST")?.body).toBe(JSON.stringify({ all: true })));
    expect(calls.find((call) => call.method === "POST")?.url).toBe("/api/runs/seen");
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/notices/summary").length).toBeGreaterThan(noticeLoads));
  });

  it("says when there are no runs yet", async () => {
    api(makeRunPage());
    const router = renderApp("/runs");
    expect(await screen.findByText("No runs yet")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open sync jobs" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs"));
  });

  it("says when no run matches the filter and offers all runs", async () => {
    api(makeRunPage());
    const router = renderApp("/runs?filter=failed");
    expect(await screen.findByText("No runs in Failed")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all runs" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("says when a page is past the last one and offers the first page", async () => {
    api({ ...makeRunPage(), page: 4, pageCount: 2, counts: { all: 40, active: 0, failed: 2, skipped: 0, "dry-run": 0, notices: 2 } });
    const router = renderApp("/runs?filter=failed&page=4");
    expect(await screen.findByText("No runs on page 4")).toBeTruthy();
    expect(screen.queryByText("No runs in Failed")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Go to the first page" }));
    await waitFor(() => expect(router.state.location.search).toBe("?filter=failed"));
  });

  it("keeps the header while loading", async () => {
    api(() => new Promise<Response>(() => undefined));
    renderApp("/runs");
    expect(await screen.findByText("Loading runs…")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Run history" })).toBeTruthy();
  });

  it("shows an error and loads again on Try again", async () => {
    let answers = 0;
    api(() =>
      ++answers === 1
        ? Response.json({ code: "internal", message: "The database is busy." }, { status: 500 })
        : Response.json(makeRunPage([makeEndedRun()])),
    );
    renderApp("/runs");
    expect(await screen.findByText("The database is busy.")).toBeTruthy();
    expect(screen.getByText("Couldn't load the run history")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table")).toBeTruthy();
  });
});
