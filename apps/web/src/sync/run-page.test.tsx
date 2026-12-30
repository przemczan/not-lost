import type { RunDetail, RunLogLine, RunLogPage, RunStepRecord } from "@notlost/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, mockApi, MockEventSource, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { formatTime } from "../ui/index.ts";
import { makeJob, makeLogLine, makeRun, makeRunDetail } from "./test-helpers.ts";

type Answers = Parameters<typeof mockApi>[0];

const AT = "2026-12-07T10:00:00.000Z";
const LATER = "2026-12-07T10:01:00.000Z";

function logPage(lines: RunLogLine[] = [], overrides: Partial<RunLogPage> = {}): RunLogPage {
  return { lines, hasOlder: false, logSeq: lines.at(-1)?.seq ?? 0, logTrimmed: 0, logRemovedAt: null, ...overrides };
}

function step(name: RunStepRecord["step"], outcome: RunStepRecord["outcome"], endedAt: string | null = LATER): RunStepRecord {
  return { step: name, startedAt: AT, endedAt, outcome };
}

const doneSteps = [
  step("queued", "done"),
  step("waking", "done"),
  step("mounting", "done"),
  step("copying", "done"),
  step("finishing", "done"),
];

/** An ended run that succeeded, with all its steps done. */
function endedRun(overrides: Partial<RunDetail> = {}): RunDetail {
  return makeRunDetail({
    status: "succeeded",
    step: null,
    endedAt: "2026-12-07T10:05:00.000Z",
    filesCopied: 1204,
    bytesCopied: 3_200_000_000,
    filesDeleted: 3,
    steps: doneSteps,
    settings: {
      address: "//nas/photos",
      sourceSubpath: "2024",
      destinationPath: "photos",
      mirror: true,
      automaticSnapshots: true,
      excludes: [],
    },
    logSeq: 2,
    ...overrides,
  });
}

function api(run: RunDetail, log: RunLogPage = logPage([makeLogLine(1), makeLogLine(2)]), extra: Answers = {}) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/runs/r1": () => Response.json(run),
    "GET /api/runs/r1/log": () => Response.json(log),
    ...extra,
  });
}

async function openRun() {
  renderApp("/runs/r1");
  await screen.findByRole("heading", { name: "Run of Photos" });
}

const timelineItem = (title: string) =>
  screen
    .getAllByText(title)
    .map((node) => node.closest("li"))
    .find((li) => li !== null);

describe("Run", () => {
  beforeEach(installEventSource);

  it("shows a succeeded run's summary, steps and log", async () => {
    api(endedRun({ snapshotName: "notlost-2026-12-07" }));
    await openRun();

    expect(screen.getByText("Succeeded")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Photos" }).getAttribute("href")).toBe("/jobs/j1");
    expect(screen.getAllByRole("link", { name: "Backup A" })[0]?.getAttribute("href")).toBe("/disks/d1");
    expect(screen.getByRole("link", { name: "tank" }).getAttribute("href")).toBe("/pools/p1");
    expect(screen.getByText("//nas/photos/2024")).toBeTruthy();
    expect(screen.getByText("Files copied")).toBeTruthy();
    expect(screen.getByText("1,204 files")).toBeTruthy();
    expect(screen.getByText("3.2 GB")).toBeTruthy();
    expect(screen.getByText("3 files")).toBeTruthy();
    expect(screen.getByText("4 min 55 s")).toBeTruthy();
    expect(screen.getByText("notlost-2026-12-07")).toBeTruthy();

    for (const title of ["Waking disk", "Mounting share", "Copying", "Finishing"]) {
      expect(timelineItem(title)?.textContent).toContain("Done · 1 min 0 s");
    }
    const log = await screen.findByRole("log", { name: "Run log" });
    expect(within(log).getByText("line 1")).toBeTruthy();
    expect(within(log).getByText("line 2")).toBeTruthy();

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel run" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mark seen" })).toBeNull();
    // An ended run's log is stored whole: no stream for it.
    expect(MockEventSource.instances.some((source) => source.url.startsWith("/api/runs/r1/events"))).toBe(false);
    expect(screen.queryByText("Live")).toBeNull();
  });

  it("shows a queued run waiting, with Cancel run and its steps pending", async () => {
    api(makeRunDetail({ status: "queued", step: "queued", startedAt: null, steps: [step("queued", null, null)] }), logPage());
    await openRun();
    expect(screen.getByRole("heading", { name: "Waiting" })).toBeTruthy();
    expect(screen.getByText(/It runs after the runs before it on Backup A end/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel run" })).toBeTruthy();
    expect(timelineItem("Waking disk")?.textContent).toContain("Waiting");
    expect(await screen.findByText("No log lines yet.")).toBeTruthy();
  });

  it("shows a running copy's live progress, steps and the live log", async () => {
    const run = makeRunDetail({
      steps: [step("queued", "done"), step("waking", "done"), step("mounting", "done"), step("copying", null, null)],
      logSeq: 2,
      progress: { bytes: 1_500_000_000, percent: 40, bytesPerSecond: 25_000_000, files: 320, deleted: 2, currentFile: "2024/IMG_0042.jpg" },
    });
    api(run);
    await openRun();

    expect(screen.getByRole("heading", { name: "Progress" })).toBeTruthy();
    const bar = screen.getByRole("progressbar", { name: "Copying" });
    expect(bar.getAttribute("aria-valuetext")).toBe("320 files · 1.5 GB copied");
    expect(screen.getByText("320 files · 1.5 GB")).toBeTruthy();
    expect(screen.getByText("2 files")).toBeTruthy();
    expect(screen.getByText("25.0 MB/s")).toBeTruthy();
    expect(screen.getByText("2024/IMG_0042.jpg")).toBeTruthy();
    expect(screen.getByText("Elapsed")).toBeTruthy();
    expect(timelineItem("Mounting share")?.textContent).toContain("Done");
    expect(screen.getAllByText("Copying").length).toBeGreaterThan(0);
    expect(screen.getByText("In progress")).toBeTruthy();
    expect(timelineItem("Finishing")?.textContent).toContain("Waiting");

    // The stream opens past the stored lines; the Live badge shows while it is open.
    await waitFor(() => expect(MockEventSource.at("/api/runs/r1/events").url).toBe("/api/runs/r1/events?after=2"));
    const stream = MockEventSource.at("/api/runs/r1/events");
    act(() => stream.open());
    expect(await screen.findByText("Live")).toBeTruthy();
    act(() => stream.emit("run.log", { type: "run.log", line: { ...makeLogLine(3, "rsync: read error"), kind: "error" } }));
    const errorLine = await within(screen.getByRole("log")).findByText("rsync: read error");
    expect(errorLine.className).toContain("text-danger-fg");
    expect(within(screen.getByRole("log")).getByText("line 1").className).not.toContain("text-danger-fg");

    act(() =>
      stream.emit("run.progress", {
        type: "run.progress",
        runId: "r1",
        progress: {
          bytes: 2_000_000_000,
          percent: 60,
          bytesPerSecond: 30_000_000,
          files: 400,
          deleted: 2,
          currentFile: "2024/IMG_0100.jpg",
        },
      }),
    );
    expect(await screen.findByText("2024/IMG_0100.jpg")).toBeTruthy();
    expect(screen.getByText("30.0 MB/s")).toBeTruthy();
  });

  it("shows a failed run's error and what to do, with Run again and Mark seen", async () => {
    api(
      endedRun({
        status: "failed",
        notice: true,
        seen: false,
        error: { code: "share-mount-failed", message: "mount error(13): Permission denied" },
        steps: [step("queued", "done"), step("waking", "done"), step("mounting", "failed")],
      }),
      logPage([makeLogLine(1), { ...makeLogLine(2, "mount error(13)"), kind: "error" }]),
    );
    await openRun();

    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("The run failed")).toBeTruthy();
    expect(alert.textContent).toContain("The share couldn't be mounted.");
    expect(alert.textContent).toContain("mount error(13): Permission denied");
    expect(screen.getByText("New")).toBeTruthy();
    expect(timelineItem("Mounting share")?.textContent).toContain("Failed");
    expect(timelineItem("Copying")?.textContent).toContain("Didn't run");
    expect(screen.getByRole("button", { name: "Run again" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mark seen" })).toBeTruthy();
  });

  it("links to the disk when a disk problem made the run fail", async () => {
    api(endedRun({ status: "failed", error: { code: "wake-failed", message: "No answer." } }));
    await openRun();
    expect(within(screen.getByRole("alert")).getByRole("link", { name: "Open Backup A" }).getAttribute("href")).toBe("/disks/d1");
  });

  it("names the Pool and Disk of a destroyed Pool without links", async () => {
    api(endedRun({ status: "failed", poolId: null, diskIds: [], error: { code: "wake-failed", message: "No answer." } }));
    await openRun();

    const summary = within(screen.getByRole("region", { name: "Summary" }));
    expect(summary.getByText("tank")).toBeTruthy();
    expect(summary.getByText("Backup A")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "tank" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Backup A" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Open Backup A" })).toBeNull();
  });

  it("shows an interrupted run", async () => {
    api(endedRun({ status: "failed", error: { code: "interrupted", message: "The server restarted." } }));
    await openRun();
    const alert = screen.getByRole("alert");
    expect(within(alert).getByText("The run was interrupted")).toBeTruthy();
    expect(alert.textContent).toContain("Run again to continue: the files copied so far stay.");
  });

  it("shows a run missed while NotLost was stopped, with the time it was scheduled for", async () => {
    const scheduledFor = "2026-12-07T02:00:00.000Z";
    api(
      endedRun({ status: "skipped", trigger: "schedule", scheduledFor, skipReason: "missed", startedAt: null, steps: [], notice: true }),
      logPage(),
    );
    await openRun();
    expect(screen.getByText("The run was skipped")).toBeTruthy();
    expect(screen.getByText("Missed while NotLost was stopped")).toBeTruthy();
    expect(screen.getByText(`Scheduled for ${formatTime(scheduledFor)}`)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Run again" })).toBeTruthy();
  });

  it("shows a run skipped because the job was already running", async () => {
    const scheduledFor = "2026-12-07T02:00:00.000Z";
    api(
      endedRun({ status: "skipped", trigger: "schedule", scheduledFor, skipReason: "already-running", startedAt: null, steps: [] }),
      logPage(),
    );
    await openRun();
    expect(screen.getByText("The run was skipped")).toBeTruthy();
    expect(screen.getByText("Already running")).toBeTruthy();
    expect(screen.getByText(`Scheduled for ${formatTime(scheduledFor)}`)).toBeTruthy();
  });

  it("shows a run that succeeded with a warning", async () => {
    api(endedRun({ warning: { code: "files-vanished", message: "Vanished." }, notice: true }));
    await openRun();
    expect(screen.getByText("The run succeeded with a warning")).toBeTruthy();
    expect(screen.getByText("Some files vanished from the share while they were copied.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });

  it("shows a cancelled run: the files copied so far stay", async () => {
    api(
      endedRun({
        status: "cancelled",
        steps: [step("queued", "done"), step("waking", "done"), step("mounting", "done"), step("copying", "cancelled")],
      }),
    );
    await openRun();
    expect(screen.getByText("The run was cancelled")).toBeTruthy();
    expect(screen.getByText("The files copied so far stay, and the next run continues them.")).toBeTruthy();
    expect(timelineItem("Finishing")?.textContent).toContain("Didn't run");
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Run Photos?")).toBeTruthy();
    expect(within(dialog).getByRole<HTMLInputElement>("checkbox", { name: /Dry run/ }).checked).toBe(false);
  });

  it("shows a dry run's counts as what would change, and Run now opens Run now with Dry run unticked", async () => {
    const calls = api(endedRun({ dryRun: true }), undefined, {
      "GET /api/jobs/j1": () => Response.json(makeJob()),
      "POST /api/jobs/j1/runs": () => Response.json({ runId: "r9" }, { status: 202 }),
      "GET /api/runs/r9": () => Response.json(makeRunDetail({ id: "r9", status: "queued", step: "queued", startedAt: null })),
      "GET /api/runs/r9/log": () => Response.json(logPage()),
    });
    await openRun();
    expect(screen.getAllByText("Dry run").length).toBeGreaterThan(0);
    expect(screen.getByText(/The counts are what a run would copy and delete/)).toBeTruthy();
    expect(screen.getByText("Files it would copy")).toBeTruthy();
    expect(screen.getByText("Files it would delete")).toBeTruthy();
    expect(screen.getByText("None: a dry run takes no snapshot")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Run now" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole<HTMLInputElement>("checkbox", { name: /Dry run/ }).checked).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Run now" }));
    await waitFor(() =>
      expect(calls.find((call) => call.method === "POST")?.body).toBe(JSON.stringify({ dryRun: false, keepAwake: false })),
    );
    // The new run opens on the same route, afresh: the dialog doesn't stay open over it.
    expect(await screen.findByRole("heading", { name: "Waiting" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says there is no snapshot when automatic snapshots were off for the job", async () => {
    const run = endedRun();
    api({ ...run, settings: run.settings && { ...run.settings, automaticSnapshots: false } });
    await openRun();

    expect(screen.getByText("None: automatic snapshots are off for this job")).toBeTruthy();
  });

  it("keeps a dry run's own reason for no snapshot when automatic snapshots are off", async () => {
    const run = endedRun({ dryRun: true });
    api({ ...run, settings: run.settings && { ...run.settings, automaticSnapshots: false } });
    await openRun();

    expect(screen.getByText("None: a dry run takes no snapshot")).toBeTruthy();
  });

  it("names a deleted job without a link and offers no Run again", async () => {
    api(endedRun({ status: "failed", jobId: null, jobName: "Old music", error: { code: "failed", message: "x" } }));
    renderApp("/runs/r1");
    await screen.findByRole("heading", { name: "Run of Old music" });
    expect(screen.getByText("Job deleted")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Old music" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });

  it("says when the log was trimmed", async () => {
    api(endedRun({ logTrimmed: 1520 }));
    await openRun();
    expect(screen.getByText("The log was trimmed")).toBeTruthy();
    expect(screen.getByText(/1,520 older lines were dropped/)).toBeTruthy();
  });

  it("says when the log expired and keeps the summary", async () => {
    const calls = api(endedRun({ logRemovedAt: "2027-01-07T10:00:00.000Z" }));
    await openRun();
    expect(screen.getByText("The log has expired")).toBeTruthy();
    expect(screen.getByText("1,204 files")).toBeTruthy();
    expect(screen.queryByRole("log")).toBeNull();
    expect(calls.some((call) => call.url.startsWith("/api/runs/r1/log"))).toBe(false);
  });

  it("asks for the error lines alone with Errors only", async () => {
    const calls = api(endedRun(), undefined, {
      "GET /api/runs/r1/log?errorsOnly=true": () => Response.json(logPage([{ ...makeLogLine(2, "rsync error"), kind: "error" }])),
    });
    await openRun();
    await within(await screen.findByRole("log")).findByText("line 1");

    fireEvent.click(screen.getByRole("switch", { name: "Errors only" }));
    const log = screen.getByRole("log");
    expect(await within(log).findByText("rsync error")).toBeTruthy();
    await waitFor(() => expect(within(log).queryByText("line 1")).toBeNull());
    expect(calls.some((call) => call.url === "/api/runs/r1/log?errorsOnly=true")).toBe(true);
  });

  it("loads older lines with Show older lines", async () => {
    const calls = api(endedRun({ logSeq: 6 }), logPage([makeLogLine(5), makeLogLine(6)], { hasOlder: true }), {
      "GET /api/runs/r1/log?before=5": () => Response.json(logPage([makeLogLine(3), makeLogLine(4)], { hasOlder: false, logSeq: 6 })),
    });
    await openRun();
    const log = await screen.findByRole("log");
    await within(log).findByText("line 5");

    fireEvent.click(screen.getByRole("button", { name: "Show older lines" }));
    expect(await within(log).findByText("line 3")).toBeTruthy();
    expect([...log.children].map((line) => line.textContent)).toEqual(["line 3", "line 4", "line 5", "line 6"]);
    expect(calls.some((call) => call.url === "/api/runs/r1/log?before=5")).toBe(true);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show older lines" })).toBeNull());
  });

  it("keeps the older lines joined to the newest ones when the newest page is asked again and moved on", async () => {
    let newestAnswers = 0;
    let run = makeRunDetail({ logSeq: 6 });
    api(run, logPage([makeLogLine(5), makeLogLine(6)], { hasOlder: true }), {
      "GET /api/runs/r1": () => Response.json(run),
      "GET /api/runs/r1/log": () =>
        ++newestAnswers === 1
          ? Response.json(logPage([makeLogLine(5), makeLogLine(6)], { hasOlder: true }))
          : Response.json(logPage([makeLogLine(7), makeLogLine(8)], { hasOlder: true })),
      "GET /api/runs/r1/log?before=5": () => Response.json(logPage([makeLogLine(3), makeLogLine(4)], { hasOlder: true, logSeq: 6 })),
      "GET /api/runs/r1/log?before=7": () => Response.json(logPage([makeLogLine(5), makeLogLine(6)], { hasOlder: true, logSeq: 8 })),
      "GET /api/runs/r1/log?before=3": () => Response.json(logPage([makeLogLine(1), makeLogLine(2)], { hasOlder: false, logSeq: 8 })),
    });
    await openRun();
    const log = await screen.findByRole("log");
    await within(log).findByText("line 5");
    fireEvent.click(screen.getByRole("button", { name: "Show older lines" }));
    await within(log).findByText("line 3");

    // The run ends (the stream was down, so lines 7 and 8 came with no stream): the newest page moves on.
    run = makeRunDetail({ logSeq: 8, status: "succeeded", step: null, endedAt: LATER });
    act(() =>
      MockEventSource.at("/api/runs/events").emit("run.ended", {
        type: "run.ended",
        run: makeRun({ status: "succeeded", step: null, endedAt: LATER }),
      }),
    );
    await waitFor(() =>
      expect([...log.children].map((line) => line.textContent)).toEqual(["line 3", "line 4", "line 5", "line 6", "line 7", "line 8"]),
    );
  });

  it("asks for the lines a run logged after the newest one shown, once it ended", async () => {
    let newestAnswers = 0;
    api(endedRun({ logSeq: 3 }), undefined, {
      "GET /api/runs/r1/log": () =>
        ++newestAnswers === 1
          ? Response.json(logPage([makeLogLine(1), makeLogLine(2)]))
          : Response.json(logPage([makeLogLine(1), makeLogLine(2), makeLogLine(3)])),
    });
    await openRun();
    const log = await screen.findByRole("log");
    expect(await within(log).findByText("line 3")).toBeTruthy();
    expect(newestAnswers).toBe(2);
  });

  it("asks before Cancel run and cancels the run", async () => {
    const calls = api(makeRunDetail({ logSeq: 0 }), logPage(), {
      "POST /api/runs/r1/cancel": () => new Response(null, { status: 202 }),
    });
    await openRun();
    fireEvent.click(screen.getByRole("button", { name: "Cancel run" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Cancel the run of Photos?")).toBeTruthy();
    expect(dialog.textContent).toContain("The files copied so far stay");
    expect(calls.some((call) => call.method === "POST")).toBe(false);

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel run" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/runs/r1/cancel")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says why Cancel run was refused", async () => {
    api(makeRunDetail({ step: "finishing" }), logPage(), {
      "POST /api/runs/r1/cancel": () => Response.json({ code: "finishing", message: "Finishing." }, { status: 409 }),
    });
    await openRun();
    fireEvent.click(screen.getByRole("button", { name: "Cancel run" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel run" }));
    expect(await screen.findByText("The run is finishing, so it can't be cancelled now.")).toBeTruthy();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("says a run that already ended can't be cancelled", async () => {
    api(makeRunDetail(), logPage(), {
      "POST /api/runs/r1/cancel": () => Response.json({ code: "not-cancellable", message: "Ended." }, { status: 409 }),
    });
    await openRun();
    fireEvent.click(screen.getByRole("button", { name: "Cancel run" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel run" }));
    expect(await screen.findByText("The run has already ended, so there is nothing to cancel.")).toBeTruthy();
  });

  it("marks the run seen and loads the notices again", async () => {
    const calls = api(endedRun({ status: "skipped", skipReason: "already-running", notice: true }), logPage(), {
      "POST /api/runs/r1/seen": () => new Response(null, { status: 204 }),
    });
    await openRun();
    const noticeLoads = calls.filter((call) => call.url === "/api/notices/summary").length;
    fireEvent.click(screen.getByRole("button", { name: "Mark seen" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/runs/r1/seen")).toBe(true));
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/notices/summary").length).toBeGreaterThan(noticeLoads));
  });

  it("keeps the header while loading", async () => {
    mockApi({
      "GET /api/session": signedIn,
      "GET /api/notices/summary": noUnseen,
      "GET /api/runs/r1": () => new Promise<Response>(() => undefined),
    });
    renderApp("/runs/r1");
    expect(await screen.findByText("Loading run…")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Run" })).toBeTruthy();
  });

  it("shows an error and loads again on Try again", async () => {
    let answers = 0;
    mockApi({
      "GET /api/session": signedIn,
      "GET /api/notices/summary": noUnseen,
      "GET /api/runs/r1": () =>
        ++answers === 1 ? Response.json({ code: "not-found", message: "No such run." }, { status: 404 }) : Response.json(endedRun()),
      "GET /api/runs/r1/log": () => Response.json(logPage()),
    });
    renderApp("/runs/r1");
    expect(await screen.findByText("No such run.")).toBeTruthy();
    expect(screen.getByText("Couldn't load the run")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Run of Photos" })).toBeTruthy();
  });
});
