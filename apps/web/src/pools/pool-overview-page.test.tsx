import type { DiskLease, PoolDetail, PoolStatusView } from "@notlost/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  installEventSource,
  makeDisk,
  makePool,
  makePoolDetail,
  makePoolStatus,
  makeQueue,
  makeRun,
  makeRunPage,
  makeScan,
  mockApi,
  MockEventSource,
  noUnseen,
  renderApp,
  signedIn,
} from "../../test/index.ts";
import { formatTime } from "../ui/index.ts";

type Answers = Parameters<typeof mockApi>[0];

const accepted = () => new Response(null, { status: 202 });
const noContent = () => new Response(null, { status: 204 });
const refuse = (code: string) => () => Response.json({ code, message: `Refused: ${code}.` }, { status: 409 });
const lease = (overrides: Partial<DiskLease>): DiskLease => ({
  id: "l1",
  kind: "hand",
  holderId: "hand",
  expiresAt: null,
  keepAwake: true,
  ...overrides,
});
const imported = { state: "imported" } as const;

function serve(pool: PoolDetail, status: PoolStatusView | null = null, extra: Answers = {}) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/pools/p1": () => Response.json(pool),
    "GET /api/pools/p1/status": () => Response.json({ status }),
    "GET /api/disks/d1/queue": () => Response.json(makeQueue()),
    "GET /api/runs": () => Response.json(makeRunPage()),
    "GET /api/schedules/upcoming": () => Response.json({ timeZone: "UTC", runs: [] }),
    ...extra,
  });
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const header = async () => screen.findByRole("heading", { name: "tank" });
const sentTo = (calls: ReturnType<typeof mockApi>, url: string) => calls.filter((call) => call.method === "POST" && call.url === url);

async function chooseFromMenu(label: string) {
  fireEvent.click(button("More actions for tank"));
  fireEvent.click(await screen.findByRole("menuitem", { name: label }));
}

describe("Pool › Overview", () => {
  beforeEach(installEventSource);

  it("shows the header: name, state, Layout with its Disk, Wake pool, the tabs and the breadcrumbs", async () => {
    serve(makePoolDetail());
    renderApp("/pools/p1");

    await header();
    expect(screen.getByText("Not imported")).toBeTruthy();
    const disk = screen.getAllByRole("link", { name: "Backup A" })[0];
    expect(disk?.getAttribute("href")).toBe("/disks/d1");
    expect(screen.getByText(/Single · Whole disk on/, { selector: "span" })).toBeTruthy();
    expect(button("Wake pool")).toBeTruthy();
    const tabs = within(screen.getByRole("navigation", { name: "Pool sections" }));
    expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Overview",
      "Datasets",
      "Zvols",
      "Sync jobs",
      "Snapshots",
      "Files",
      "Settings",
    ]);
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    await waitFor(() =>
      expect(crumbs.getAllByRole("listitem").map((item) => item.textContent?.replace("/", "").trim())).toEqual([
        "Disks",
        "Backup A",
        "tank",
      ]),
    );
    expect(crumbs.getByRole("link", { name: "Backup A" }).getAttribute("href")).toBe("/disks/d1");
    // Pools have no sidebar entry: Disks stays selected.
    expect(screen.getByRole("button", { name: "Disks" }).getAttribute("aria-current")).toBe("page");
  });

  it("lists the stored disks while not imported, and says to wake the pool", async () => {
    serve(makePoolDetail());
    renderApp("/pools/p1");

    const status = within(await screen.findByRole("region", { name: "Status" }));
    expect(status.getByRole("link", { name: "Backup A" })).toBeTruthy();
    expect(status.getByText("Whole disk")).toBeTruthy();
    expect(status.getByText("Wake the pool to read its status.")).toBeTruthy();
    expect(status.queryByText("Checksum")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Scrub" })).getByText("Wake the pool to see its last scrub.")).toBeTruthy();
  });

  it("shows a member on a Partition by its number", async () => {
    const members = [
      {
        diskId: "d1",
        diskLabel: "Backup A",
        partitionUuid: "a1b2",
        partitionNumber: 2,
        wholeDisk: false,
        vdevGuid: null,
        missingSince: null,
      },
    ];
    serve(makePoolDetail({ members }));
    renderApp("/pools/p1");

    const status = within(await screen.findByRole("region", { name: "Status" }));
    expect(status.getByText("Partition 2")).toBeTruthy();
  });

  it("says since when a stored Mirror disk is missing while the pool isn't imported", async () => {
    const missingSince = "2026-12-05T08:00:00.000Z";
    const [first] = makePoolDetail().members;
    const members = [
      { ...first!, vdevGuid: "1" },
      { ...first!, diskId: "d2", diskLabel: "Backup B", vdevGuid: "2", missingSince },
    ];
    serve(makePoolDetail({ layout: "mirror", members }));
    renderApp("/pools/p1");

    const status = within(await screen.findByRole("region", { name: "Status" }));
    const row = within(status.getByRole("row", { name: /Backup B/ }));
    expect(row.getByText(`Missing since ${formatTime(missingSince)}`)).toBeTruthy();
  });

  it("says it is reading the status of a pool imported before its first status read", async () => {
    serve(makePoolDetail(imported));
    renderApp("/pools/p1");

    const status = within(await screen.findByRole("region", { name: "Status" }));
    expect(await status.findByText("Reading the pool's status…")).toBeTruthy();
    expect(status.queryByText("Wake the pool to read its status.")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Scrub" })).getByText("Reading the pool's last scrub…")).toBeTruthy();
  });

  it("shows the status of an imported pool: its state, disks with errors and damaged files", async () => {
    const status = makePoolStatus({
      state: "degraded",
      members: [
        {
          vdevGuid: "1",
          diskId: "d1",
          diskLabel: "Backup A",
          device: "sdb",
          state: "online",
          readErrors: 0,
          writeErrors: 0,
          checksumErrors: 3,
          missingSince: null,
        },
        {
          vdevGuid: "2",
          diskId: "d2",
          diskLabel: "Backup B",
          device: null,
          state: "unavailable",
          readErrors: 0,
          writeErrors: 0,
          checksumErrors: 0,
          missingSince: null,
        },
      ],
      dataErrors: 2,
      message: "One or more devices has experienced an error.",
    });
    serve(makePoolDetail({ ...imported, layout: "mirror" }), status);
    renderApp("/pools/p1");

    const card = within(await screen.findByRole("region", { name: "Status" }));
    expect(await card.findByText("Degraded")).toBeTruthy();
    expect(within(card.getByRole("row", { name: /Backup A/ })).getByText("3")).toBeTruthy();
    expect(within(card.getByRole("row", { name: /Backup B/ })).getByText("Missing")).toBeTruthy();
    expect(card.getByText("2 files are damaged: One or more devices has experienced an error.")).toBeTruthy();
  });

  it("says when no file is damaged", async () => {
    serve(makePoolDetail(imported), makePoolStatus());
    renderApp("/pools/p1");
    const card = within(await screen.findByRole("region", { name: "Status" }));
    expect(await card.findByText("No damaged files")).toBeTruthy();
    // The pool's state, and its one disk's.
    expect(card.getAllByText("Online")).toHaveLength(2);
  });

  it("shows the last scrub and starts one with no confirmation", async () => {
    const calls = serve(makePoolDetail(imported), makePoolStatus({ scan: makeScan({ bytesRepaired: 0 }) }), {
      "POST /api/pools/p1/scrub": noContent,
    });
    renderApp("/pools/p1");

    const card = within(await screen.findByRole("region", { name: "Scrub" }));
    expect(await card.findByText(/^Last scrub .*, 6 h 12 min: no errors, 0 B repaired$/)).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "Start scrub" }));
    await waitFor(() => expect(sentTo(calls, "/api/pools/p1/scrub").map((call) => call.body)).toEqual(['{"action":"start"}']));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts a scrub from the header's menu", async () => {
    const calls = serve(makePoolDetail(imported), makePoolStatus(), { "POST /api/pools/p1/scrub": noContent });
    renderApp("/pools/p1");
    await header();
    await chooseFromMenu("Start scrub");
    await waitFor(() => expect(sentTo(calls, "/api/pools/p1/scrub").map((call) => call.body)).toEqual(['{"action":"start"}']));
  });

  it("shows a running scrub's progress and stops it", async () => {
    const running = makeScan({ state: "running", progress: 0.42, finishedAt: null, bytesRepaired: 1_000_000, errors: 0 });
    const calls = serve(
      makePoolDetail({ ...imported, scan: { kind: "scrub", progress: 0.42, startedAt: running.startedAt } }),
      makePoolStatus({ scan: running }),
      { "POST /api/pools/p1/scrub": noContent },
    );
    renderApp("/pools/p1");

    const card = within(await screen.findByRole("region", { name: "Scrubbing" }));
    expect(card.getByRole("progressbar", { name: "Scrub progress" }).getAttribute("aria-valuenow")).toBe("42");
    expect(await card.findByText(/1\.0 MB repaired, 0 errors so far/)).toBeTruthy();
    expect(card.getByText("The pool stays awake until it ends.")).toBeTruthy();
    fireEvent.click(card.getByRole("button", { name: "Stop scrub" }));
    await waitFor(() => expect(sentTo(calls, "/api/pools/p1/scrub").map((call) => call.body)).toEqual(['{"action":"stop"}']));
  });

  it("shows a resilver the same way, with no Stop", async () => {
    serve(
      makePoolDetail({ ...imported, scan: { kind: "resilver", progress: 0.1, startedAt: "2026-12-07T09:00:00.000Z" } }),
      makePoolStatus(),
    );
    renderApp("/pools/p1");

    const card = within(await screen.findByRole("region", { name: "Resilvering" }));
    expect(card.getByRole("progressbar", { name: "Resilver progress" })).toBeTruthy();
    expect(card.queryByRole("button", { name: "Stop scrub" })).toBeNull();
    expect(screen.getAllByText("Resilvering").length).toBeGreaterThan(1);
    expect(button("Sleep pool").disabled).toBe(true);
  });

  it("wakes a pool that isn't imported", async () => {
    const calls = serve(makePoolDetail(), null, { "POST /api/pools/p1/wake": accepted });
    renderApp("/pools/p1");
    await header();
    fireEvent.click(button("Wake pool"));
    await waitFor(() => expect(sentTo(calls, "/api/pools/p1/wake")).toHaveLength(1));
  });

  it("sleeps an imported pool, and can't while a run is queued or running", async () => {
    const calls = serve(makePoolDetail(imported), makePoolStatus(), { "POST /api/pools/p1/sleep": accepted });
    renderApp("/pools/p1");
    await header();
    fireEvent.click(button("Sleep pool"));
    await waitFor(() => expect(sentTo(calls, "/api/pools/p1/sleep").map((call) => call.body)).toEqual(["{}"]));
  });

  it("can't sleep while a run is queued or running, and says why", async () => {
    serve(makePoolDetail({ ...imported, leases: [lease({ kind: "run", holderId: "r1" })] }), makePoolStatus());
    renderApp("/pools/p1");
    await header();
    expect(button("Sleep pool").disabled).toBe(true);
    expect(screen.getByText("A run is queued or running, so the pool can't sleep.")).toBeTruthy();
  });

  it("asks to stop the scrub before it sleeps, then sleeps with stopScrub", async () => {
    const calls = serve(
      makePoolDetail({ ...imported, scan: { kind: "scrub", progress: 0.5, startedAt: "2026-12-07T09:00:00.000Z" } }),
      makePoolStatus(),
      { "POST /api/pools/p1/sleep": accepted },
    );
    renderApp("/pools/p1");
    await header();
    fireEvent.click(button("Sleep pool"));
    expect(await screen.findByRole("dialog", { name: "Stop the scrub and sleep?" })).toBeTruthy();
    expect(sentTo(calls, "/api/pools/p1/sleep")).toHaveLength(0);
    fireEvent.click(button("Stop the scrub and sleep"));
    await waitFor(() => expect(sentTo(calls, "/api/pools/p1/sleep").map((call) => call.body)).toEqual(['{"stopScrub":true}']));
  });

  it("asks to end browsing when Export pool is refused with browse-open, then exports with endBrowsing", async () => {
    let answer = refuse("browse-open");
    const calls = serve(makePoolDetail(imported), makePoolStatus(), { "POST /api/pools/p1/export": () => answer() });
    renderApp("/pools/p1");
    await header();
    await chooseFromMenu("Export pool");
    expect(await screen.findByRole("dialog", { name: "End browsing and export?" })).toBeTruthy();
    expect(screen.queryByText("Couldn't export the pool")).toBeNull();

    answer = accepted;
    fireEvent.click(button("End browsing and export"));
    await waitFor(() => expect(sentTo(calls, "/api/pools/p1/export").map((call) => call.body)).toEqual(["{}", '{"endBrowsing":true}']));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("asks to stop the scrub when Export pool is refused with scrub-running", async () => {
    let answer = refuse("scrub-running");
    const calls = serve(makePoolDetail(imported), makePoolStatus(), { "POST /api/pools/p1/export": () => answer() });
    renderApp("/pools/p1");
    await header();
    await chooseFromMenu("Export pool");
    expect(await screen.findByRole("dialog", { name: "Stop the scrub and export?" })).toBeTruthy();

    answer = accepted;
    fireEvent.click(button("Stop the scrub and export"));
    await waitFor(() => expect(sentTo(calls, "/api/pools/p1/export").map((call) => call.body)).toEqual(["{}", '{"stopScrub":true}']));
  });

  it("shows another refusal of Export pool with the server's message", async () => {
    serve(makePoolDetail(imported), makePoolStatus(), { "POST /api/pools/p1/export": refuse("resilvering") });
    renderApp("/pools/p1");
    await header();
    await chooseFromMenu("Export pool");
    expect(await screen.findByText("Couldn't export the pool")).toBeTruthy();
    expect(screen.getByText("Refused: resilvering.")).toBeTruthy();
  });

  it("shows the Pool's problem as an alert", async () => {
    serve(makePoolDetail({ problem: { code: "unsupported-layout", message: "It is a raidz pool.", at: "2026-12-07T10:00:00.000Z" } }));
    renderApp("/pools/p1");
    await header();
    expect(screen.getAllByText("Unsupported layout").length).toBeGreaterThan(0);
    expect(screen.getByText(/NotLost manages Single and two-way Mirror pools only, and won't import tank\./)).toBeTruthy();
    expect(button("Wake pool").disabled).toBe(true);
  });

  it.each([
    ["pool-degraded", "Pool degraded", false],
    ["pool-incomplete", "Pool incomplete", true],
    ["stale-mirror-disk", "Stale disk", false],
    ["unknown-member", "Changed outside NotLost", true],
  ] as const)("shows a Mirror's %s problem as an alert with its message", async (code, title, wakeBlocked) => {
    serve(makePoolDetail({ layout: "mirror", problem: { code, message: `The ${code} message.`, at: "2026-12-07T10:00:00.000Z" } }));
    renderApp("/pools/p1");
    await header();
    expect(screen.getAllByText(title).length).toBeGreaterThan(0);
    expect(screen.getByText(`The ${code} message.`)).toBeTruthy();
    expect(button("Wake pool").disabled).toBe(wakeBlocked);
  });

  const inUseElsewhere = {
    code: "pool-in-use-elsewhere",
    message: "The pool was last used by nas-2.",
    at: "2026-12-07T10:00:00.000Z",
  } as const;

  it("imports a pool in use elsewhere only after the tick", async () => {
    const calls = serve(makePoolDetail({ problem: inUseElsewhere }), null, { "POST /api/pools/p1/import-anyway": accepted });
    renderApp("/pools/p1");

    await header();
    expect(screen.getByText("The pool was last used by nas-2.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import anyway" }));
    const dialog = await screen.findByRole("dialog", { name: "Import the pool anyway?" });
    expect(within(dialog).getByText(/audit log/)).toBeTruthy();
    const confirm = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Import anyway" });
    expect(confirm.disabled).toBe(true);

    fireEvent.click(within(dialog).getByRole("checkbox", { name: "No other system is using this pool" }));
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    await waitFor(() => expect(sentTo(calls, "/api/pools/p1/import-anyway")[0]?.body).toBe('{"confirmed":true}'));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows a failed Import anyway inside its dialog, and forgets it on Cancel", async () => {
    serve(makePoolDetail({ problem: inUseElsewhere }), null, {
      "POST /api/pools/p1/import-anyway": () =>
        Response.json({ code: "not-applicable", message: "The pool is no longer in use elsewhere." }, { status: 409 }),
    });
    renderApp("/pools/p1");

    fireEvent.click(await screen.findByRole("button", { name: "Import anyway" }));
    const dialog = await screen.findByRole("dialog", { name: "Import the pool anyway?" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "No other system is using this pool" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Import anyway" }));

    expect(await within(dialog).findByText("Couldn't import the pool")).toBeTruthy();
    expect(within(dialog).getByText("The pool is no longer in use elsewhere.")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Couldn't import the pool")).toBeNull();
  });

  it("offers Add disk on a Mirror whose other disk isn't added", async () => {
    serve(makePoolDetail({ layout: "mirror", problem: { code: "pool-incomplete", message: "Add it.", at: "2026-12-07T10:00:00.000Z" } }));
    const router = renderApp("/pools/p1");
    await header();
    fireEvent.click(button("Add disk"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/new"));
  });

  it("says since when a Mirror disk is missing, and reads a degraded pool as imported", async () => {
    const missingSince = "2026-12-05T08:00:00.000Z";
    const status = makePoolStatus({
      state: "degraded",
      members: [
        { ...makePoolStatus().members[0]!, vdevGuid: "1" },
        {
          vdevGuid: "2",
          diskId: "d2",
          diskLabel: "Backup B",
          device: null,
          state: "unavailable",
          readErrors: 0,
          writeErrors: 0,
          checksumErrors: 0,
          missingSince,
        },
      ],
    });
    serve(makePoolDetail({ state: "degraded", layout: "mirror" }), status);
    renderApp("/pools/p1");

    const card = within(await screen.findByRole("region", { name: "Status" }));
    const row = within(await card.findByRole("row", { name: /Backup B/ }));
    expect(row.getByText(`Missing since ${formatTime(missingSince)}`)).toBeTruthy();
    expect(button("Sleep pool")).toBeTruthy();
  });

  it("shows this pool's queue and recent runs, and its details", async () => {
    const other = makeRun({ id: "r2", jobName: "Music", poolId: "p9", status: "queued" });
    const mine = makeRun({ id: "r1", jobName: "Photos", status: "queued" });
    const calls = serve(makePoolDetail(), null, {
      "GET /api/disks/d1/queue": () => Response.json(makeQueue({ queued: [mine, other] })),
    });
    renderApp("/pools/p1");

    const queue = within(await screen.findByRole("region", { name: "Queue" }));
    expect(await queue.findByRole("link", { name: "Photos" })).toBeTruthy();
    expect(queue.queryByRole("link", { name: "Music" })).toBeNull();
    await waitFor(() => expect(calls.some((call) => call.url.startsWith("/api/runs?") && call.url.includes("poolId=p1"))).toBe(true));
    const details = within(screen.getByRole("region", { name: "Details" }));
    expect(details.getByText("1234567890123456789")).toBeTruthy();
    expect(details.getByText("Single · Whole disk on Backup A")).toBeTruthy();
  });

  it("follows the Pool from the disk event stream and reads its status again when it is imported", async () => {
    const calls = serve(makePoolDetail(), makePoolStatus());
    renderApp("/pools/p1");
    await header();
    expect(button("Wake pool")).toBeTruthy();
    const before = calls.filter((call) => call.url === "/api/pools/p1/status").length;

    act(() =>
      MockEventSource.at("/api/disks/events").emit("disk.state", {
        type: "disk.state",
        disk: makeDisk({ state: { power: "awake", poolImported: true }, pools: [makePool({ state: "imported" })] }),
      }),
    );
    expect(await screen.findByRole("button", { name: "Sleep pool" })).toBeTruthy();
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/pools/p1/status").length).toBeGreaterThan(before));
    expect(await within(screen.getByRole("region", { name: "Status" })).findByText("No damaged files")).toBeTruthy();
  });
});
