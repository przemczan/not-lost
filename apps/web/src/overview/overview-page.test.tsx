import type { DiskDetail, RunSummary, ScheduleTimeline, UpcomingRun } from "@notlost/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installEventSource,
  makeDisk,
  makeEndedRun,
  makePool,
  makeRun,
  makeRunPage,
  makeScheduledRun,
  makeScheduleTimeline,
  mockApi,
  MockEventSource,
  renderApp,
  summaryOf,
  TEST_TIME_ZONE,
  warningHealth,
} from "../../test/index.ts";
import { formatTime, setHostTimeZone } from "../ui/index.ts";

type Answers = Parameters<typeof mockApi>[0];

const NOTICES = "GET /api/runs?filter=notices&page=1";
const ACTIVE = "GET /api/runs?filter=active&page=1";
const UPCOMING = "GET /api/schedules/upcoming?limit=5";

/** How often the disk and sync queries poll while their stream is down. */
const POLL_MS = 5000;

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();

interface Fixture {
  disks?: DiskDetail[];
  notices?: RunSummary[];
  noticePages?: { pageCount: number; notices: number };
  active?: RunSummary[];
  upcoming?: UpcomingRun[];
  timeline?: Partial<ScheduleTimeline>;
  timeZone?: string;
  unseen?: () => number;
  extra?: Answers;
}

/** The Overview's endpoints; `active` and `notices` are read on each request, so a test can change them. */
function api(fixture: Fixture = {}) {
  const state = { notices: fixture.notices ?? [], active: fixture.active ?? [] };
  const disks = fixture.disks ?? [makeDisk()];
  const upcoming = () => Response.json({ timeZone: fixture.timeZone ?? TEST_TIME_ZONE, runs: fixture.upcoming ?? [] });
  const calls = mockApi({
    "GET /api/session": () =>
      Response.json({ signedIn: true, pausedUntil: null, passwordSet: true, timeZone: fixture.timeZone ?? TEST_TIME_ZONE }),
    "GET /api/notices/summary": () => Response.json({ unseen: fixture.unseen?.() ?? state.notices.length }),
    "GET /api/disks": () => Response.json({ disks: disks.map(summaryOf) }),
    [NOTICES]: () =>
      Response.json(
        makeRunPage(
          state.notices,
          fixture.noticePages === undefined
            ? {}
            : {
                pageCount: fixture.noticePages.pageCount,
                counts: { all: 0, active: 0, failed: 0, skipped: 0, "dry-run": 0, notices: fixture.noticePages.notices },
              },
        ),
      ),
    [ACTIVE]: () => Response.json(makeRunPage(state.active)),
    "GET /api/runs": () => Response.json(makeRunPage([])),
    [UPCOMING]: upcoming,
    "GET /api/schedules/upcoming": upcoming,
    "GET /api/schedules/timeline": () => Response.json(makeScheduleTimeline(fixture.timeline)),
    "GET /api/jobs": () => Response.json({ jobs: [] }),
    ...fixture.extra,
  });
  return { calls, state };
}

const failedRun = (overrides: Partial<RunSummary> = {}) =>
  makeEndedRun({
    id: "rf",
    status: "failed",
    error: { code: "rsync-failed", message: "rsync exited with 23." },
    notice: true,
    ...overrides,
  });
const skippedRun = (overrides: Partial<RunSummary> = {}) =>
  makeEndedRun({
    id: "rs",
    jobId: "j2",
    jobName: "Music",
    status: "skipped",
    skipReason: "missed",
    startedAt: null,
    notice: true,
    ...overrides,
  });
const warningRun = (overrides: Partial<RunSummary> = {}) =>
  makeEndedRun({
    id: "rw",
    jobId: "j3",
    jobName: "Docs",
    warning: { code: "files-vanished", message: "Some files vanished." },
    notice: true,
    ...overrides,
  });

function noticeAlert(title: string): HTMLElement {
  const alert = screen.getByText(title).closest<HTMLElement>("[role=alert], [role=status]");
  if (alert === null) throw new Error(`No alert titled ${title}.`);
  return alert;
}

beforeEach(() => {
  installEventSource();
});

afterEach(() => {
  vi.useRealTimers();
  setHostTimeZone(null);
});

describe("Overview", () => {
  it("shows loading until the disks, notices and active runs are in", async () => {
    api({ extra: { "GET /api/disks": () => new Promise<Response>(() => undefined) } });
    renderApp("/");
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeTruthy();
    expect(await screen.findByText("Loading the overview…")).toBeTruthy();
  });

  it("says when it couldn't load, and Try again asks for everything again", async () => {
    let failing = true;
    const { calls } = api({
      extra: {
        "GET /api/disks": () =>
          failing
            ? Response.json({ code: "internal", message: "The database is busy." }, { status: 500 })
            : Response.json({ disks: [summaryOf(makeDisk())] }),
      },
    });
    renderApp("/");
    expect(await screen.findByText("Couldn't load the overview")).toBeTruthy();

    const before = (url: string) => calls.filter((call) => call.url === url).length;
    const counts = [
      "/api/disks",
      "/api/runs?filter=notices&page=1",
      "/api/runs?filter=active&page=1",
      "/api/schedules/upcoming?limit=5",
    ].map((url) => [url, before(url)] as const);
    failing = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("region", { name: "Running now" })).toBeTruthy();
    for (const [url, count] of counts) expect(before(url)).toBeGreaterThan(count);
  });

  it("keeps a failed schedule in its own card, with Try again", async () => {
    let failing = true;
    api({
      upcoming: [{ jobId: "j1", jobName: "Photos", poolId: "p1", diskIds: ["d1"], at: inAnHour() }],
      extra: {
        [UPCOMING]: () =>
          failing
            ? Response.json({ code: "internal", message: "The scheduler is down." }, { status: 500 })
            : Response.json({
                timeZone: TEST_TIME_ZONE,
                runs: [{ jobId: "j1", jobName: "Photos", poolId: "p1", diskIds: ["d1"], at: inAnHour() }],
              }),
      },
    });
    renderApp("/");

    const card = await screen.findByRole("region", { name: "Next scheduled runs" });
    expect(await within(card).findByText("Couldn't load the scheduled runs")).toBeTruthy();
    expect(screen.getByRole("region", { name: "Running now" })).toBeTruthy();

    failing = false;
    fireEvent.click(within(card).getByRole("button", { name: "Try again" }));
    expect(await within(card).findByRole("link", { name: "Photos" })).toBeTruthy();
  });

  it("offers Add disk and the nas-sync migrate command when there are no disks yet", async () => {
    const { calls } = api({ disks: [] });
    const router = renderApp("/");

    expect(await screen.findByText("No disks yet")).toBeTruthy();
    const migrate = screen.getByRole("region", { name: "Moving from nas-sync?" });
    expect(within(migrate).getByText("sudo notlost migrate-nas-sync <config.json>")).toBeTruthy();
    expect(within(migrate).getByRole("button", { name: "Copy command" })).toBeTruthy();

    fireEvent.click(screen.getAllByRole("button", { name: "Add disk" })[1] ?? document.body);
    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/new"));
    expect(calls.some((call) => call.url.includes("snapshot"))).toBe(false);
  });

  it("offers Prepare a disk when there are no disks yet", async () => {
    api({ disks: [] });
    const router = renderApp("/");

    expect(await screen.findByText("No disks yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Prepare a disk" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/prepare"));
  });

  it("is all quiet with the next scheduled run when nothing needs attention", async () => {
    const at = inAnHour();
    api({ upcoming: [{ jobId: "j1", jobName: "Photos", poolId: "p1", diskIds: ["d1"], at }] });
    renderApp("/");

    expect(await screen.findByText("All quiet")).toBeTruthy();
    expect(await screen.findByText(`Nothing needs your attention. Next run: Photos at ${formatTime(at)}.`)).toBeTruthy();
    expect(screen.getByText("Nothing is running.")).toBeTruthy();
  });

  it("shows one alert per notice with the tone of its outcome", async () => {
    api({ notices: [failedRun(), skippedRun(), warningRun()] });
    renderApp("/");

    await screen.findByText("Photos to Backup A failed");
    expect(noticeAlert("Photos to Backup A failed").getAttribute("role")).toBe("alert");
    expect(noticeAlert("Music to Backup A was skipped").getAttribute("role")).toBe("status");
    expect(noticeAlert("Docs to Backup A succeeded with a warning").getAttribute("role")).toBe("status");
    expect(screen.queryByText("All quiet")).toBeNull();

    const failed = noticeAlert("Photos to Backup A failed");
    expect(within(failed).getByRole("link", { name: "View run" }).getAttribute("href")).toBe("/runs/rf");
    expect(within(failed).getByRole("link", { name: "View job" }).getAttribute("href")).toBe("/jobs/j1");
  });

  it("points to Run history for the notices past the first page", async () => {
    api({ notices: [failedRun()], noticePages: { pageCount: 2, notices: 53 } });
    renderApp("/");

    expect(await screen.findByText(/52 more notices in/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Run history" }).getAttribute("href")).toBe("/runs");
  });

  it("hides a notice once it is marked seen and refreshes the sidebar count", async () => {
    let unseen = 1;
    const { calls, state } = api({
      notices: [failedRun()],
      unseen: () => unseen,
      extra: { "POST /api/runs/rf/seen": () => new Response(null, { status: 204 }) },
    });
    renderApp("/");

    expect(await screen.findByRole("button", { name: /^Run history\s*1$/ })).toBeTruthy();
    state.notices = [];
    unseen = 0;
    fireEvent.click(within(noticeAlert("Photos to Backup A failed")).getByRole("button", { name: "Mark seen" }));

    await waitFor(() => expect(screen.queryByText("Photos to Backup A failed")).toBeNull());
    expect(calls.some((call) => call.method === "POST" && call.url === "/api/runs/rf/seen")).toBe(true);
    expect(await screen.findByRole("button", { name: "Run history" })).toBeTruthy();
  });

  it("offers Run again only on failed or skipped runs of a job that still exists, with the run's dry-run choice", async () => {
    const { calls } = api({
      notices: [failedRun({ dryRun: true }), skippedRun(), warningRun(), failedRun({ id: "rd", jobId: null, jobName: "Old" })],
      extra: { "POST /api/jobs/j1/runs": () => Response.json({ runId: "r9" }, { status: 202 }) },
    });
    renderApp("/");

    await screen.findByText("Photos to Backup A failed");
    expect(within(noticeAlert("Music to Backup A was skipped")).getByRole("button", { name: "Run again" })).toBeTruthy();
    expect(within(noticeAlert("Docs to Backup A succeeded with a warning")).queryByRole("button", { name: "Run again" })).toBeNull();
    const deleted = noticeAlert("Old to Backup A failed");
    expect(within(deleted).queryByRole("button", { name: "Run again" })).toBeNull();
    expect(within(deleted).getByText("The job was deleted")).toBeTruthy();

    fireEvent.click(within(noticeAlert("Photos to Backup A failed")).getByRole("button", { name: "Run again" }));
    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/jobs/j1/runs")).toBe(true));
    const start = calls.find((call) => call.method === "POST" && call.url === "/api/jobs/j1/runs");
    expect(JSON.parse(start?.body ?? "{}")).toEqual({ dryRun: true, keepAwake: false });
  });

  it("offers Open run when the job is already queued or running", async () => {
    api({
      notices: [failedRun()],
      extra: {
        "POST /api/jobs/j1/runs": () =>
          Response.json({ code: "already-active", message: "The job is already queued or running.", runId: "r7" }, { status: 409 }),
      },
    });
    const router = renderApp("/");

    await screen.findByText("Photos to Backup A failed");
    fireEvent.click(within(noticeAlert("Photos to Backup A failed")).getByRole("button", { name: "Run again" }));

    const alert = noticeAlert("Photos to Backup A failed");
    fireEvent.click(await within(alert).findByRole("link", { name: "Open run" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/runs/r7"));
  });

  it("links a notice a disk problem caused to its disk", async () => {
    api({
      notices: [failedRun({ error: { code: "wake-failed", message: "The disk didn't wake." } }), skippedRun()],
    });
    renderApp("/");

    const diskCaused = await waitFor(() => noticeAlert("Photos to Backup A failed"));
    expect(within(diskCaused).getByRole("link", { name: "Open Backup A" }).getAttribute("href")).toBe("/disks/d1");
    expect(within(noticeAlert("Music to Backup A was skipped")).queryByRole("link", { name: "Open Backup A" })).toBeNull();
  });

  it("shows each running run's live progress and its disk's queue, from the runs stream", async () => {
    const running = makeRun({
      progress: { bytes: 1_000_000, percent: 10, bytesPerSecond: 500_000, files: 12, deleted: 0, currentFile: "a.jpg" },
    });
    const queued = makeRun({
      id: "r2",
      jobId: "j2",
      jobName: "Music",
      status: "queued",
      step: null,
      startedAt: null,
      queuedAt: "2026-12-07T10:01:00.000Z",
    });
    const { state } = api({ active: [queued, running] });
    renderApp("/");

    const block = await screen.findByRole("region", { name: "Running on Backup A" });
    expect(within(block).getByText(/12 files/)).toBeTruthy();
    expect(
      within(within(block).getByRole("list", { name: "Next in queue on Backup A" })).getByRole("link", { name: "Music" }),
    ).toBeTruthy();

    const moved = { ...running, progress: { ...running.progress!, files: 40 } };
    act(() => MockEventSource.at("/api/runs/events").emit("run.state", { type: "run.state", run: moved }));
    expect(await within(block).findAllByText(/40 files/)).not.toHaveLength(0);

    const added = makeRun({
      id: "r3",
      jobId: "j3",
      jobName: "Docs",
      status: "queued",
      step: null,
      startedAt: null,
      queuedAt: "2026-12-07T10:02:00.000Z",
    });
    state.active = [added, queued, moved];
    act(() => MockEventSource.at("/api/runs/events").emit("run.state", { type: "run.state", run: added }));
    const queue = within(block).getByRole("list", { name: "Next in queue on Backup A" });
    await waitFor(() =>
      expect(
        within(queue)
          .getAllByRole("link")
          .map((link) => link.textContent),
      ).toEqual(["Music", "Docs"]),
    );
  });

  it("shows a scrubbing or resilvering Pool's progress under Running now, once for a Mirror on two Disks", async () => {
    const scrubbing = makePool({
      id: "p1",
      name: "tank",
      state: "imported",
      scan: { kind: "scrub", progress: 0.25, startedAt: "2026-12-07T09:00:00.000Z" },
    });
    const resilvering = makePool({
      id: "p2",
      name: "media",
      layout: "mirror",
      state: "imported",
      scan: { kind: "resilver", progress: 0.6, startedAt: "2026-12-07T09:00:00.000Z" },
    });
    api({
      disks: [
        makeDisk({ state: { power: "awake", poolImported: true }, pools: [scrubbing, resilvering] }),
        makeDisk({ id: "d2", label: "Backup B", state: { power: "awake", poolImported: true }, pools: [resilvering] }),
      ],
    });
    renderApp("/");

    const card = within(await screen.findByRole("region", { name: "Running now" }));
    const scrub = within(await card.findByRole("region", { name: "Scrubbing tank" }));
    expect(scrub.getByRole("progressbar", { name: "Scrubbing tank" }).getAttribute("aria-valuenow")).toBe("25");
    expect(scrub.getByRole("link", { name: "tank" }).getAttribute("href")).toBe("/pools/p1");
    expect(card.getAllByRole("region", { name: "Resilvering media" })).toHaveLength(1);
    expect(card.queryByText("Nothing is running.")).toBeNull();
  });

  it("warns once about a degraded or incomplete Mirror, links to its Pool, and isn't all quiet", async () => {
    const at = "2026-12-07T09:00:00.000Z";
    const degraded = makePool({
      id: "p2",
      name: "media",
      layout: "mirror",
      state: "degraded",
      problem: { code: "pool-degraded", message: "Mirrored on Backup A and Backup B, but Backup B is missing.", at },
    });
    const incomplete = makePool({
      id: "p3",
      name: "vault",
      layout: "mirror",
      problem: { code: "pool-incomplete", message: "Pool vault is mirrored, but its other disk isn't added yet.", at },
    });
    api({
      disks: [
        makeDisk({ state: { power: "awake", poolImported: true }, pools: [degraded, incomplete] }),
        makeDisk({ id: "d2", label: "Backup B", pools: [degraded] }),
      ],
    });
    renderApp("/");

    const notices = within(await screen.findByRole("region", { name: "Pool notices" }));
    expect(notices.getAllByText("Pool media is degraded")).toHaveLength(1);
    expect(notices.getByText("Mirrored on Backup A and Backup B, but Backup B is missing.")).toBeTruthy();
    expect(notices.getByRole("link", { name: "Open media" }).getAttribute("href")).toBe("/pools/p2");
    expect(notices.getByText("Pool vault is missing its other disk")).toBeTruthy();
    expect(notices.getByRole("link", { name: "Open vault" }).getAttribute("href")).toBe("/pools/p3");
    expect(screen.queryByText("All quiet")).toBeNull();
  });

  it("offers Add a new mirror disk on an incomplete Mirror: it marks the other disk lost, wakes the pool and goes on to Replace", async () => {
    const at = "2026-12-07T09:00:00.000Z";
    const [first] = makePool().members;
    const incomplete = makePool({
      id: "p3",
      name: "vault",
      layout: "mirror",
      members: [
        { ...first!, vdevGuid: "111" },
        { ...first!, diskId: null, diskLabel: null, vdevGuid: "222" },
      ],
      problem: { code: "pool-incomplete", message: "Pool vault is mirrored, but its other disk isn't added yet.", at },
    });
    const { calls } = api({
      disks: [makeDisk({ pools: [incomplete] })],
      extra: {
        "POST /api/pools/p3/members/222/lost": () => new Response(null, { status: 204 }),
        "POST /api/pools/p3/wake": () => new Response(null, { status: 202 }),
      },
    });
    const router = renderApp("/");

    const notices = within(await screen.findByRole("region", { name: "Pool notices" }));
    fireEvent.click(notices.getByRole("button", { name: "Add a new mirror disk" }));
    const dialog = within(await screen.findByRole("dialog", { name: "vault's other disk is lost" }));
    expect(dialog.getByText(/If the other disk holds anything newer than this one, it is lost\./)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Treat it as lost" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/pools/p3/mirror/replace"));
    expect(router.state.location.search).toBe("?member=222");
    const posted = calls.filter((call) => call.method === "POST").map((call) => call.url);
    expect(posted).toContain("/api/pools/p3/members/222/lost");
    expect(posted).toContain("/api/pools/p3/wake");
  });

  it("asks for the notices again when a run ends", async () => {
    const { calls, state } = api({ active: [makeRun()] });
    renderApp("/");

    await screen.findByRole("region", { name: "Running on Backup A" });
    const ended = failedRun({ id: "r1" });
    state.active = [];
    state.notices = [ended];
    act(() => MockEventSource.at("/api/runs/events").emit("run.ended", { type: "run.ended", run: ended }));

    expect(await screen.findByText("Photos to Backup A failed")).toBeTruthy();
    expect(calls.filter((call) => call.url === "/api/runs?filter=notices&page=1").length).toBeGreaterThan(1);
  });

  it("shows a card per disk and updates its badge from the disks stream", async () => {
    const disk = makeDisk({
      state: { space: { allocatedBytes: 500_000_000_000, sizeBytes: 2_000_000_000_000, at: "2026-12-07T09:00:00.000Z" } },
    });
    const neverRead = makeDisk({ id: "d2", label: "Backup B" });
    const { calls } = api({
      disks: [disk, neverRead],
      active: [makeRun({ poolId: "p2", diskIds: ["d2"], diskLabel: "Backup B" })],
      upcoming: [{ jobId: "j1", jobName: "Photos", poolId: "p1", diskIds: ["d1"], at: inAnHour() }],
    });
    renderApp("/");

    const cards = await screen.findByRole("region", { name: "Disks" });
    const first = within(cards).getByRole("region", { name: "Backup A" });
    const second = within(cards).getByRole("region", { name: "Backup B" });
    expect(within(first).getByText("Asleep")).toBeTruthy();
    expect(within(first).getByRole("progressbar", { name: "Space" })).toBeTruthy();
    expect(within(second).queryByRole("progressbar")).toBeNull();
    expect(within(first).getByText("Empty")).toBeTruthy();
    expect(within(second).getByText("Running")).toBeTruthy();

    act(() =>
      MockEventSource.at("/api/disks/events").emit("disk.state", {
        type: "disk.state",
        disk: makeDisk({ state: { ...disk.state, power: "awake", poolImported: true } }),
      }),
    );
    expect(await within(first).findByText("Awake")).toBeTruthy();
    expect(calls.some((call) => call.url.includes("snapshot"))).toBe(false);
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
  });

  it("shows each disk's health beside its badge and in its list, and opens the SMART details from the icon", async () => {
    const disk = makeDisk({ state: { health: warningHealth() } });
    const neverRead = makeDisk({ id: "d2", label: "Backup B" });
    const { calls } = api({ disks: [disk, neverRead] });
    renderApp("/");

    const cards = await screen.findByRole("region", { name: "Disks" });
    const first = within(cards).getByRole("region", { name: "Backup A" });
    const second = within(cards).getByRole("region", { name: "Backup B" });
    expect(within(first).getByText("Health", { selector: "dt" }).nextElementSibling?.textContent).toBe("Check soon");
    expect(within(second).getByText("Health", { selector: "dt" }).nextElementSibling?.textContent).toBe("Not read yet");
    expect(within(second).getByRole("button", { name: "Health: Not read yet" })).toBeTruthy();

    fireEvent.click(within(first).getByRole("button", { name: "Health: Check soon" }));
    const dialog = within(screen.getByRole("dialog", { name: "Disk health (SMART)" }));
    expect(dialog.getByText("Backup A")).toBeTruthy();
    expect(dialog.getByText("The disk was at 57 °C; it should stay under 55 °C.")).toBeTruthy();
    expect(dialog.getByText(/The disk is asleep: these values are from its last read\./)).toBeTruthy();
    expect(calls.some((call) => call.method !== "GET")).toBe(false);
  });

  it("lists the next scheduled runs in the host's time zone and drops those that passed", async () => {
    const at = "2099-12-07T14:05:00.000Z";
    api({
      timeZone: "Asia/Tokyo",
      upcoming: [
        { jobId: "j9", jobName: "Old", poolId: "p1", diskIds: ["d1"], at: "2000-01-01T00:00:00.000Z" },
        { jobId: "j1", jobName: "Photos", poolId: "p1", diskIds: ["d1"], at },
      ],
      notices: [failedRun()],
    });
    renderApp("/");

    const card = await screen.findByRole("region", { name: "Next scheduled runs" });
    // 14:05 UTC is 23:05 in Tokyo.
    expect(await within(card).findByText("7 Dec 2099, 23:05")).toBeTruthy();
    expect(within(card).queryByText("Old")).toBeNull();
  });

  it("shows the Schedule under Running now, on Day, and the disks under Next scheduled runs", async () => {
    api({ disks: [makeDisk(), makeDisk({ id: "d2", label: "Backup B" })], timeline: { scheduled: [makeScheduledRun()] } });
    renderApp("/");

    const schedule = await screen.findByRole("region", { name: "Schedule" });
    const chart = await within(schedule).findByRole("figure", { name: "Schedule" });
    expect(within(schedule).getByRole("radio", { name: "Day" }).getAttribute("aria-checked")).toBe("true");
    // A lane per disk, labelled with a link to its disk.
    expect(within(chart).getAllByRole("list")).toHaveLength(2);
    expect(within(chart).getByRole("link", { name: "Backup B" }).getAttribute("href")).toBe("/disks/d2");

    const left = screen.getByRole("region", { name: "Running now" }).parentElement;
    expect(left?.contains(schedule)).toBe(true);
    const right = screen.getByRole("region", { name: "Next scheduled runs" }).parentElement;
    const disks = screen.getByRole("region", { name: "Disks" });
    expect(right?.contains(disks)).toBe(true);
    expect(right?.contains(schedule)).toBe(false);
    expect(left?.parentElement).toBe(right?.parentElement);
  });

  it("links an empty Schedule to Sync jobs", async () => {
    api();
    renderApp("/");

    const schedule = await screen.findByRole("region", { name: "Schedule" });
    expect(await within(schedule).findByText(/No scheduled runs in this window/)).toBeTruthy();
    expect(within(schedule).getByRole("link", { name: "Sync jobs" }).getAttribute("href")).toBe("/jobs");
  });

  it("says when nothing is scheduled and links to Sync jobs", async () => {
    api();
    renderApp("/");

    const card = await screen.findByRole("region", { name: "Next scheduled runs" });
    expect(await within(card).findByText(/No scheduled runs/)).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Sync jobs" }).getAttribute("href")).toBe("/jobs");
  });

  it("falls back to polling while the streams are down", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = api();
    renderApp("/");

    await screen.findByText("All quiet");
    act(() => MockEventSource.at("/api/runs/events").giveUp());
    act(() => MockEventSource.at("/api/disks/events").giveUp());
    const loads = (url: string) => calls.filter((call) => call.url === url).length;
    const before = [loads("/api/disks"), loads("/api/runs?filter=notices&page=1"), loads("/api/runs?filter=active&page=1")];

    await act(() => vi.advanceTimersByTimeAsync(POLL_MS));
    expect(loads("/api/disks")).toBeGreaterThan(before[0] ?? 0);
    expect(loads("/api/runs?filter=notices&page=1")).toBeGreaterThan(before[1] ?? 0);
    expect(loads("/api/runs?filter=active&page=1")).toBeGreaterThan(before[2] ?? 0);
  });
});
