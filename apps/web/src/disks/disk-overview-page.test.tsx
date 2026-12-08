import type { DiskDetail, DiskLayout, DiskLease } from "@notlost/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { formatTime } from "../ui/index.ts";
import { failingHealth, installEventSource, makeDisk, makePool, makeTwoPools, MockEventSource, unknownHealth } from "./test-helpers.ts";

const base = {
  "GET /api/session": signedIn,
  "GET /api/notices/summary": noUnseen,
  "GET /api/pools/p1/retention": () => Response.json({ disk: { days: 7, weeks: 4, months: 6, years: 0 }, datasets: [] }),
};
const AT = "2026-12-07T10:00:00.000Z";

const serve = (disk: DiskDetail) => ({ ...base, "GET /api/disks/d1": () => Response.json(disk) });
const accepted = () => new Response(null, { status: 202 });
const lease = (overrides: Partial<DiskLease>): DiskLease => ({
  id: "l1",
  kind: "hand",
  holderId: "hand",
  expiresAt: null,
  keepAwake: true,
  ...overrides,
});
const awake = { power: "awake", poolImported: true } as const;
/** A Partitions and pools row's first three cells: Partition, Size and Pool. */
const partitionSizeAndPool = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .slice(0, 3)
    .map((cell) => cell.textContent);
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

describe("Disk › Overview", () => {
  beforeEach(installEventSource);
  afterEach(() => vi.useRealTimers());

  it("shows the header, tabs, details and space of an awake disk", async () => {
    mockApi(serve(makeDisk({ state: { ...awake, space: { sizeBytes: 2_000_000_000_000, allocatedBytes: 500_000_000_000, at: AT } } })));
    renderApp("/disks/d1");

    expect(await screen.findByRole("heading", { name: "Backup A" })).toBeTruthy();
    expect(screen.getByText("WD Elements 2TB · 2.0 TB")).toBeTruthy();
    const tabs = within(screen.getByRole("navigation", { name: "Disk sections" }));
    expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual(["Overview", "Settings"]);
    expect(tabs.getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBe("page");
    expect(tabs.getByRole("link", { name: "Settings" }).getAttribute("href")).toBe("/disks/d1/settings");
    expect(screen.getByText("1058:2621:WX12")).toBeTruthy();
    expect(screen.getByText("Sleeps when the queue is empty")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Space" })).toBeTruthy();
    expect(screen.getByText("What keeps it awake")).toBeTruthy();
  });

  it("shows no Pool, GUID or Retention in the details", async () => {
    mockApi(serve(makeDisk({ state: awake })));
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    const details = within(screen.getByRole("region", { name: "Details" }));
    expect(details.getAllByText(/./, { selector: "dt" }).map((term) => term.textContent)).toEqual([
      "Fingerprint",
      "USB port",
      "Sleep setting",
      "Last woken",
      "Next run",
    ]);
    expect(screen.queryByText("1234567890123456789")).toBeNull();
    expect(screen.queryByText("Retention")).toBeNull();
    expect(screen.queryByText("GUID")).toBeNull();
  });

  it("shows the disk's health in the Space & health card, with its key facts and the SMART details", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime("2026-12-07T10:00:00.000Z");
    mockApi(serve(makeDisk({ state: { ...awake, health: failingHealth() } })));
    renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Space & health" }));
    const health = within(card.getByRole("region", { name: "Health" }));
    expect(health.getByText("Health: Replace soon")).toBeTruthy();
    expect(health.getByText("Read 2 h ago")).toBeTruthy();
    expect(health.queryByText(/asleep/)).toBeNull();
    expect(health.getByText("8 sectors are waiting to be moved out of use.")).toBeTruthy();
    expect(health.getByText("Temperature", { selector: "dt" }).nextElementSibling?.textContent).toBe("34 °C");
    expect(health.getByText("Powered on for", { selector: "dt" }).nextElementSibling?.textContent).toBe("2 years 3 months");
    expect(health.getByText("Bad sectors", { selector: "dt" }).nextElementSibling?.textContent).toBe("32");
    expect(health.queryByText("Power cycles")).toBeNull();

    fireEvent.click(health.getByRole("button", { name: "Show SMART details" }));
    const dialog = within(screen.getByRole("dialog", { name: "Disk health (SMART)" }));
    expect(dialog.getByRole("heading", { name: "Replace soon" })).toBeTruthy();
    expect(dialog.getByText("All SMART attributes")).toBeTruthy();
  });

  it("keeps the last health read while the disk is asleep, and says so", async () => {
    mockApi(serve(makeDisk({ state: { health: unknownHealth() } })));
    renderApp("/disks/d1");
    const health = within(await screen.findByRole("region", { name: "Health" }));
    expect(health.getByText("Health: Unknown")).toBeTruthy();
    expect(health.getByText(/The disk is asleep: these values are from its last read\./)).toBeTruthy();
    expect(
      health.getByText("The USB adapter doesn't pass SMART data through. NotLost reads the disk's health when it next wakes."),
    ).toBeTruthy();
    expect(health.getByRole("button", { name: "Show SMART details" })).toBeTruthy();
  });

  it("says the health was not read yet, without SMART details", async () => {
    mockApi(serve(makeDisk()));
    renderApp("/disks/d1");
    const health = within(await screen.findByRole("region", { name: "Health" }));
    expect(health.getByText("Health: Not read yet")).toBeTruthy();
    expect(health.getByText("Not read yet. NotLost reads the disk's health when it next wakes.")).toBeTruthy();
    expect(health.queryByRole("button")).toBeNull();
  });

  it("shows the disk's next scheduled run in its details", async () => {
    const at = "2026-12-08T01:00:00.000Z";
    const calls = mockApi({
      ...serve(makeDisk()),
      "GET /api/schedules/upcoming?diskId=d1&limit=1": () =>
        Response.json({ timeZone: "UTC", runs: [{ jobId: "j1", jobName: "Photos", poolId: "p1", diskIds: ["d1"], at }] }),
    });
    renderApp("/disks/d1");
    await screen.findByRole("heading", { name: "Backup A" });
    const nextRun = screen.getByText("Next run", { selector: "dt" });
    await waitFor(() => expect(nextRun.nextElementSibling?.textContent).toBe(formatTime(at)));
    expect(calls.some((call) => call.url === "/api/schedules/upcoming?diskId=d1&limit=1")).toBe(true);
  });

  it("shows an em dash for Next run when no job of the disk is scheduled", async () => {
    mockApi({ ...serve(makeDisk()), "GET /api/schedules/upcoming": () => Response.json({ timeZone: "UTC", runs: [] }) });
    renderApp("/disks/d1");
    await screen.findByRole("heading", { name: "Backup A" });
    expect(screen.getByText("Next run", { selector: "dt" }).nextElementSibling?.textContent).toBe("—");
  });

  it("lists what keeps the disk awake, with until when", async () => {
    mockApi(
      serve(
        makeDisk({
          state: {
            ...awake,
            leases: [
              lease({ id: "1", kind: "run", holderId: "r1" }),
              lease({ id: "2", kind: "browse", holderId: "b1", expiresAt: "2026-12-07T14:05:00.000Z" }),
              lease({ id: "3", kind: "hand", expiresAt: "2026-12-07T15:00:00.000Z" }),
              lease({ id: "4", kind: "restart", holderId: "restart", expiresAt: "2026-12-07T16:00:00.000Z" }),
            ],
          },
        }),
      ),
    );
    renderApp("/disks/d1");

    expect(await screen.findByText("A run while it runs")).toBeTruthy();
    expect(screen.getByText(/^Browsing files until /)).toBeTruthy();
    expect(screen.getByText(/^Woken by hand until /)).toBeTruthy();
    expect(screen.getByText(/^Server restarted until /)).toBeTruthy();
  });

  it("lists a scrub and a resilver among what keeps the disk awake", async () => {
    mockApi(
      serve(
        makeDisk({
          state: {
            ...awake,
            leases: [lease({ id: "1", kind: "upkeep", holderId: "scrub" }), lease({ id: "2", kind: "upkeep", holderId: "resilver" })],
          },
        }),
      ),
    );
    renderApp("/disks/d1");

    expect(await screen.findByText("Scrubbing while it runs")).toBeTruthy();
    expect(screen.getByText("Resilvering while it runs")).toBeTruthy();
  });

  it("draws an awake disk's layout, with the Pool on each partition and free space, above the table", async () => {
    const [tank, media] = makeTwoPools();
    const layout: DiskLayout = {
      read: true,
      sizeBytes: 4_000_000_000_000,
      partitions: [
        { number: 1, sizeBytes: 2_000_000_000_000, poolId: "p1" },
        { number: 2, sizeBytes: 1_500_000_000_000, poolId: "p2" },
        { number: 3, sizeBytes: 400_000_000_000, poolId: null },
      ],
      wholeDiskPoolId: null,
      addPool: null,
    };
    mockApi({ ...serve(makeDisk({ state: awake, pools: [tank, media] })), "GET /api/disks/d1/layout": () => Response.json(layout) });
    renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Partitions and pools" }));
    const bar = await card.findByRole("img", {
      name: "Disk layout: Partition 1, 2 TB; Partition 2, 1.5 TB; Partition 3, 400 GB; Free, 100 GB",
    });
    expect([...bar.children].map((segment) => segment.getAttribute("data-category"))).toEqual(["1", "2", "3", "free"]);
    const legend = within(card.getByRole("list"));
    expect(legend.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Partition 12 TBtank",
      "Partition 21.5 TBmedia",
      "Partition 3400 GBNo pool",
      "Free100 GB",
    ]);
    const table = within(card.getByRole("table", { name: "Partitions and pools on this disk" }));
    expect(table.getAllByRole("row").slice(1).map(partitionSizeAndPool)).toEqual([
      ["Partition 1", "2.0 TB", "tank"],
      ["Partition 2", "1.5 TB", "media"],
      ["Partition 3", "400 GB", "No pool"],
    ]);
    expect(card.queryByText("Sizes are read when the disk wakes.")).toBeNull();
  });

  it("lists an asleep disk's stored Pools with their Partition, without reading its layout", async () => {
    const [tank, media] = makeTwoPools();
    const calls = mockApi(serve(makeDisk({ pools: [media, tank] })));
    renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Partitions and pools" }));
    expect(card.getByText("Sizes are read when the disk wakes.")).toBeTruthy();
    expect(card.queryByRole("img", { name: /Disk layout/ })).toBeNull();
    const table = within(card.getByRole("table", { name: "Partitions and pools on this disk" }));
    expect(table.getAllByRole("row").slice(1).map(partitionSizeAndPool)).toEqual([
      ["Partition 1", "—", "tank"],
      ["Partition 2", "—", "media"],
    ]);
    expect(calls.some((call) => call.url.endsWith("/layout"))).toBe(false);
  });

  it("reads the layout once the disk's events say it woke", async () => {
    const layout: DiskLayout = {
      read: true,
      sizeBytes: 2_000_000_000_000,
      partitions: [],
      wholeDiskPoolId: "p1",
      addPool: "whole-disk-pool",
    };
    mockApi({ ...serve(makeDisk()), "GET /api/disks/d1/layout": () => Response.json(layout) });
    renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Partitions and pools" }));
    expect(card.getByText("Sizes are read when the disk wakes.")).toBeTruthy();
    act(() => MockEventSource.at("/api/disks/events").emit("disk.state", { type: "disk.state", disk: makeDisk({ state: awake }) }));
    expect(await card.findByRole("img", { name: "Disk layout: Whole disk, 2 TB" })).toBeTruthy();
    expect(card.queryByText("Sizes are read when the disk wakes.")).toBeNull();
  });

  it("keeps a Whole-disk Pool on its one row, with Open pool", async () => {
    const layout: DiskLayout = {
      read: true,
      sizeBytes: 2_000_000_000_000,
      partitions: [],
      wholeDiskPoolId: "p1",
      addPool: "whole-disk-pool",
    };
    mockApi({ ...serve(makeDisk({ state: awake })), "GET /api/disks/d1/layout": () => Response.json(layout) });
    renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Partitions and pools" }));
    expect(await card.findByRole("img", { name: "Disk layout: Whole disk, 2 TB" })).toBeTruthy();
    expect(card.getAllByRole("row")).toHaveLength(2);
    expect(card.getByRole("link", { name: "Open pool tank" }).getAttribute("href")).toBe("/pools/p1");
  });

  it("offers Add a pool on the Partitions and pools card when the disk has space for one", async () => {
    const layout: DiskLayout = {
      read: true,
      sizeBytes: 4_000_000_000_000,
      partitions: [{ number: 1, sizeBytes: 2_000_000_000_000, poolId: "p1" }],
      wholeDiskPoolId: null,
      addPool: null,
    };
    mockApi({ ...serve(makeDisk({ state: awake })), "GET /api/disks/d1/layout": () => Response.json(layout) });
    const router = renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Partitions and pools" }));
    await card.findByRole("img", { name: /Disk layout/ });
    const action = card.getByRole("link", { name: "Add a pool" });
    expect(action.getAttribute("href")).toBe("/disks/d1/add-pool");
    fireEvent.click(action);
    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/d1/add-pool"));
  });

  it("offers Add a pool on an asleep disk, whose layout isn't read: the page reads it", async () => {
    mockApi(serve(makeDisk()));
    renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Partitions and pools" }));
    expect(card.getByRole("link", { name: "Add a pool" })).toBeTruthy();
  });

  it.each([
    ["wrong-table", "Add a pool needs a GPT partition table, and this disk has an MBR table or none."],
    ["whole-disk-pool", "A pool uses the whole disk, so there is no room for another."],
    ["no-space", "No free space or empty partition is left on this disk."],
  ] as const)("disables Add a pool for %s, saying why", async (block, reason) => {
    const layout: DiskLayout = {
      read: true,
      sizeBytes: 2_000_000_000_000,
      partitions: block === "whole-disk-pool" ? [] : [{ number: 1, sizeBytes: 2_000_000_000_000, poolId: "p1" }],
      wholeDiskPoolId: block === "whole-disk-pool" ? "p1" : null,
      addPool: block,
    };
    mockApi({ ...serve(makeDisk({ state: awake })), "GET /api/disks/d1/layout": () => Response.json(layout) });
    renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Partitions and pools" }));
    const action = await card.findByRole<HTMLButtonElement>("button", { name: "Add a pool" });
    await waitFor(() => expect(action.disabled).toBe(true));
    expect(card.getByText(reason).id).toBe(action.getAttribute("aria-describedby"));
    expect(card.queryByRole("link", { name: "Add a pool" })).toBeNull();
  });

  it("says why an awake disk's layout wasn't read", async () => {
    mockApi({
      ...serve(makeDisk({ state: awake })),
      "GET /api/disks/d1/layout": () => Response.json({ read: false, reason: "unreadable", message: null } satisfies DiskLayout),
    });
    renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Partitions and pools" }));
    expect(await card.findByText("The disk's partitions couldn't be read.")).toBeTruthy();
    expect(card.getByRole("link", { name: "Open pool tank" })).toBeTruthy();
  });

  it("gives the helper's reason when an awake disk's layout couldn't be read", async () => {
    mockApi({
      ...serve(makeDisk({ state: awake })),
      "GET /api/disks/d1/layout": () =>
        Response.json({ read: false, reason: "unreadable", message: "wipefs: I/O error" } satisfies DiskLayout),
    });
    renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Partitions and pools" }));
    expect(await card.findByText("The disk's partitions couldn't be read: wipefs: I/O error.")).toBeTruthy();
  });

  it("lists the disk's Pools, each with Open pool", async () => {
    mockApi(
      serve(
        makeDisk({
          state: awake,
          pools: [makePool({ state: "imported" }), makePool({ id: "p2", name: "media", guid: "2", layout: "mirror" })],
        }),
      ),
    );
    renderApp("/disks/d1");

    const card = within(await screen.findByRole("region", { name: "Partitions and pools" }));
    expect(card.getByRole("link", { name: "Open pool tank" }).getAttribute("href")).toBe("/pools/p1");
    expect(card.getByRole("link", { name: "Open pool media" }).getAttribute("href")).toBe("/pools/p2");
    expect(card.getByRole("link", { name: "media" }).getAttribute("href")).toBe("/pools/p2");
    expect(card.getByText("Imported")).toBeTruthy();
    expect(card.getByText("Not imported")).toBeTruthy();
  });

  it("asks before it stops a scrub, then sleeps with stopScrub", async () => {
    const calls = mockApi({
      ...serve(
        makeDisk({
          state: awake,
          pools: [makePool({ state: "imported", scan: { kind: "scrub", progress: 0.3, startedAt: AT } })],
        }),
      ),
      "POST /api/disks/d1/sleep": accepted,
    });
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    fireEvent.click(button("Sleep disk"));
    expect(await screen.findByRole("dialog", { name: "Stop the scrub and sleep?" })).toBeTruthy();
    expect(calls.some((call) => call.url === "/api/disks/d1/sleep")).toBe(false);

    fireEvent.click(button("Stop the scrub and sleep"));
    await waitFor(() => expect(calls.find((call) => call.url === "/api/disks/d1/sleep")?.body).toBe('{"stopScrub":true}'));
  });

  it("asks too when the server answers scrub-running", async () => {
    const calls = mockApi({
      ...serve(makeDisk({ state: awake })),
      "POST /api/disks/d1/sleep": () => Response.json({ code: "scrub-running", message: "A scrub is running." }, { status: 409 }),
    });
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    fireEvent.click(button("Sleep disk"));
    expect(await screen.findByRole("dialog", { name: "Stop the scrub and sleep?" })).toBeTruthy();
    expect(screen.queryByText("A scrub is running.")).toBeNull();
    fireEvent.click(button("Stop the scrub and sleep"));
    await waitFor(() =>
      expect(calls.filter((call) => call.url === "/api/disks/d1/sleep").map((call) => call.body)).toEqual(["{}", '{"stopScrub":true}']),
    );
  });

  it("wakes the disk", async () => {
    const calls = mockApi({ ...serve(makeDisk()), "POST /api/disks/d1/wake": accepted });
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    expect(button("Sleep disk").disabled).toBe(true);
    fireEvent.click(button("Wake disk"));

    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/disks/d1/wake")).toBe(true));
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/disks/d1" && call.method === "GET").length).toBeGreaterThan(1));
  });

  it("shows a failed wake with the server's message", async () => {
    mockApi({
      ...serve(makeDisk()),
      "POST /api/disks/d1/wake": () =>
        Response.json({ code: "helper-unavailable", message: "The helper is not running." }, { status: 503 }),
    });
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    fireEvent.click(button("Wake disk"));
    expect(await screen.findByText("The helper is not running.")).toBeTruthy();
  });

  it("puts an awake disk to sleep", async () => {
    const calls = mockApi({ ...serve(makeDisk({ state: awake })), "POST /api/disks/d1/sleep": accepted });
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    fireEvent.click(button("Sleep disk"));
    await waitFor(() => expect(calls.some((call) => call.url === "/api/disks/d1/sleep")).toBe(true));
    expect(calls.find((call) => call.url === "/api/disks/d1/sleep")?.body).toBe("{}");
  });

  it("can't sleep while a run is queued or running, and says why", async () => {
    mockApi(serve(makeDisk({ state: { ...awake, leases: [lease({ kind: "run", holderId: "r1" })] } })));
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    expect(button("Sleep disk").disabled).toBe(true);
    const reason = screen.getByText(/A run is queued or running/);
    expect(button("Sleep disk").getAttribute("aria-describedby")).toBe(reason.id);
    expect(reason.id).not.toBe("");
  });

  it("asks before it ends a browse session, then sleeps with endBrowsing", async () => {
    const calls = mockApi({
      ...serve(
        makeDisk({ state: { ...awake, leases: [lease({ kind: "browse", holderId: "b1", expiresAt: "2026-12-07T14:05:00.000Z" })] } }),
      ),
      "POST /api/disks/d1/sleep": accepted,
    });
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    fireEvent.click(button("Sleep disk"));
    expect(await screen.findByRole("dialog", { name: "End browsing and sleep?" })).toBeTruthy();
    expect(calls.some((call) => call.url === "/api/disks/d1/sleep")).toBe(false);

    fireEvent.click(button("End browsing and sleep"));
    await waitFor(() => expect(calls.find((call) => call.url === "/api/disks/d1/sleep")?.body).toBe('{"endBrowsing":true}'));
  });

  it("asks too when the server answers browse-open", async () => {
    mockApi({
      ...serve(makeDisk({ state: awake })),
      "POST /api/disks/d1/sleep": () => Response.json({ code: "browse-open", message: "A browse session is open." }, { status: 409 }),
    });
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    fireEvent.click(button("Sleep disk"));
    expect(await screen.findByRole("dialog", { name: "End browsing and sleep?" })).toBeTruthy();

    fireEvent.click(button("Cancel"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Couldn't put the disk to sleep")).toBeNull();
    expect(screen.queryByText("A browse session is open.")).toBeNull();
    expect(button("Sleep disk").disabled).toBe(false);
  });

  it("shows a waking disk with an indeterminate bar, the time so far and the steps", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-12-07T10:00:12.000Z"));
    mockApi(
      serve(
        makeDisk({
          state: {
            power: "waking",
            progress: { kind: "waking", step: "waiting-for-pool", startedAt: "2026-12-07T10:00:00.000Z", limitMs: 90_000 },
          },
        }),
      ),
    );
    renderApp("/disks/d1");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(screen.getByText("12 s of 90 s").getAttribute("aria-hidden")).toBe("true");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBeNull();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("12 s of 90 s");
    const steps = screen.getByRole("list", { name: "Waking the disk" });
    expect(within(steps).getByText("Waiting for the pool").closest("li")?.getAttribute("aria-current")).toBe("step");
    expect(button("Wake disk").disabled).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByText("15 s of 90 s")).toBeTruthy();
  });

  it("shows the steps of a disk going to sleep", async () => {
    mockApi(serve(makeDisk({ state: { power: "going-to-sleep", progress: { kind: "going-to-sleep", step: "exporting" } } })));
    renderApp("/disks/d1");

    const steps = await screen.findByRole("list", { name: "Going to sleep" });
    expect(within(steps).getByText("Exporting the pool").closest("li")?.getAttribute("aria-current")).toBe("step");
    expect(button("Sleep disk").disabled).toBe(true);
  });

  it("explains a disk that is not ready and wakes it again", async () => {
    const calls = mockApi({
      ...serve(makeDisk({ state: { problem: { code: "not-ready", message: "The pool did not appear in time.", at: AT } } })),
      "POST /api/disks/d1/wake": accepted,
    });
    renderApp("/disks/d1");

    expect(await screen.findByText("The pool did not appear in time.")).toBeTruthy();
    const alert = screen.getByText("The pool did not appear in time.").closest("[role='status']");
    fireEvent.click(within(alert instanceof HTMLElement ? alert : document.body).getByRole("button", { name: "Wake disk" }));
    await waitFor(() => expect(calls.some((call) => call.url === "/api/disks/d1/wake")).toBe(true));
  });

  it("shows the Wake disk of a disk that is not ready busy, and its failure, like the Power card's", async () => {
    const wakeAnswer = Promise.withResolvers<Response>();
    mockApi({
      ...serve(makeDisk({ state: { problem: { code: "not-ready", message: "The pool did not appear in time.", at: AT } } })),
      "POST /api/disks/d1/wake": () => wakeAnswer.promise,
    });
    renderApp("/disks/d1");

    await screen.findByText("The pool did not appear in time.");
    const [retry] = screen.getAllByRole<HTMLButtonElement>("button", { name: "Wake disk" });
    fireEvent.click(retry ?? document.body);
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Wake disk" }).map((wake) => wake.getAttribute("aria-busy"))).toEqual(["true", "true"]),
    );

    act(() => wakeAnswer.resolve(Response.json({ code: "helper-unavailable", message: "The helper is not running." }, { status: 503 })));
    expect(await screen.findByText("Couldn't wake the disk")).toBeTruthy();
    expect(screen.getByText("The helper is not running.")).toBeTruthy();
  });

  const at = AT;
  const poolProblem = (code: "pool-in-use-elsewhere" | "export-failed" | "locked", message: string) => ({ code, message, at });

  it("shows a Pool's problem as an alert naming the Pool, with Open pool, and no Import anyway", async () => {
    const problem = poolProblem("pool-in-use-elsewhere", "The pool was last used by nas-2.");
    mockApi(serve(makeDisk({ pools: [makePool({ problem })], state: { problem } })));
    renderApp("/disks/d1");

    expect(await screen.findByText("tank: In use elsewhere")).toBeTruthy();
    // The Disk's own copy of the problem is not shown a second time.
    expect(screen.getAllByText("The pool was last used by nas-2.")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Open pool" }).getAttribute("href")).toBe("/pools/p1");
    expect(screen.queryByRole("button", { name: "Import anyway" })).toBeNull();
  });

  it("shows an alert only for the Pool with a problem", async () => {
    const problem = poolProblem("pool-in-use-elsewhere", "The pool was last used by nas-2.");
    mockApi(serve(makeDisk({ pools: makeTwoPools().map((pool) => (pool.id === "p2" ? { ...pool, problem } : pool)), state: { problem } })));
    renderApp("/disks/d1");

    expect(await screen.findByText("media: In use elsewhere")).toBeTruthy();
    expect(screen.queryByText(/^tank: /)).toBeNull();
    expect(screen.getAllByText("The pool was last used by nas-2.")).toHaveLength(1);
    const links = screen.getAllByRole("link", { name: "Open pool" });
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["/pools/p2"]);
  });

  it("shows an alert for each Pool with a problem", async () => {
    const [tank, media] = makeTwoPools();
    mockApi(
      serve(
        makeDisk({
          pools: [
            { ...tank, problem: poolProblem("export-failed", "The pool is busy.") },
            { ...media, problem: poolProblem("locked", "Locked.") },
          ],
        }),
      ),
    );
    renderApp("/disks/d1");

    expect(await screen.findByText("tank: Export failed")).toBeTruthy();
    expect(screen.getByText("media: Locked")).toBeTruthy();
    expect(screen.getByText("The pool is busy.")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Open pool" }).map((link) => link.getAttribute("href"))).toEqual(["/pools/p1", "/pools/p2"]);
  });

  it("keeps the Disk's own problem when no Pool has the same one", async () => {
    const [tank, media] = makeTwoPools();
    mockApi(
      serve(
        makeDisk({
          pools: [tank, { ...media, problem: poolProblem("locked", "Locked.") }],
          state: { problem: { code: "not-ready", message: "The pool did not appear in time.", at } },
        }),
      ),
    );
    renderApp("/disks/d1");

    expect((await screen.findAllByText("Disk not ready")).length).toBeGreaterThan(0);
    expect(screen.getByText("The pool did not appear in time.")).toBeTruthy();
    expect(screen.getByText("media: Locked")).toBeTruthy();
  });

  it("says an asleep disk may still be spinning, and where to turn the spin-down off", async () => {
    const message = "The disk is asleep but may still be spinning: no block device.";
    mockApi(serve(makeDisk({ state: { power: "asleep", poolImported: false, problem: { code: "may-be-spinning", message, at: AT } } })));
    renderApp("/disks/d1");

    expect(await screen.findByText("The disk may still be spinning")).toBeTruthy();
    expect(screen.getByText(/may still be spinning: no block device\. If this keeps happening/)).toBeTruthy();
  });

  it("says a disk was not found (unplugged)", async () => {
    mockApi(serve(makeDisk({ state: { power: "not-found", problem: { code: "not-found", message: "No USB disk matches.", at: AT } } })));
    renderApp("/disks/d1");

    expect(await screen.findByText("Disk not found (unplugged)")).toBeTruthy();
    expect(screen.getByText("No USB disk matches.")).toBeTruthy();
  });

  it("lets the person pick which disk it is, by port", async () => {
    const calls = mockApi({
      ...serve(
        makeDisk({
          usbSerial: "",
          state: {
            problem: { code: "which-disk", message: "Two disks fit.", at: AT },
            candidates: [
              { busId: "2-1", model: "WD Elements", sizeBytes: 2_000_000_000_000, serial: "" },
              { busId: "3-4", model: "WD Elements", sizeBytes: 2_000_000_000_000, serial: "" },
            ],
          },
        }),
      ),
      "POST /api/disks/d1/confirm-port": accepted,
    });
    renderApp("/disks/d1");

    await screen.findByText("Which disk is it?");
    expect(button("Confirm").disabled).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: /Port 3-4/ }));
    fireEvent.click(button("Confirm"));

    await waitFor(() => expect(calls.find((call) => call.url === "/api/disks/d1/confirm-port")?.body).toBe('{"busId":"3-4"}'));
  });

  it("keeps the header while loading", async () => {
    mockApi({ ...base, "GET /api/disks/d1": () => new Promise<Response>(() => undefined) });
    renderApp("/disks/d1");

    expect(await screen.findByText("Loading disk…")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Disk sections" })).toBeTruthy();
  });

  it("shows an error and loads again on Try again", async () => {
    let answers = 0;
    mockApi({
      ...base,
      "GET /api/disks/d1": () =>
        ++answers === 1
          ? Response.json({ code: "not-found", message: "There is no such disk." }, { status: 404 })
          : Response.json(makeDisk()),
    });
    renderApp("/disks/d1");

    expect(await screen.findByText("There is no such disk.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Backup A" })).toBeTruthy();
  });

  it("keeps showing the disk when a later load fails", async () => {
    let answers = 0;
    const calls = mockApi({
      ...base,
      "GET /api/disks/d1": () =>
        ++answers === 1 ? Response.json(makeDisk()) : Response.json({ code: "internal", message: "Not now." }, { status: 500 }),
      "POST /api/disks/d1/wake": accepted,
    });
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    fireEvent.click(button("Wake disk"));
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/disks/d1" && call.method === "GET").length).toBe(2));
    await waitFor(() => expect(button("Wake disk").getAttribute("aria-busy")).toBeNull());
    expect(screen.queryByText("Couldn't load the disk")).toBeNull();
    expect(screen.getByText("1058:2621:WX12")).toBeTruthy();
  });

  it("follows a state pushed on the event stream", async () => {
    mockApi(serve(makeDisk()));
    renderApp("/disks/d1");

    await screen.findByRole("heading", { name: "Backup A" });
    expect(screen.getAllByText("Asleep").length).toBeGreaterThan(0);
    act(() => MockEventSource.at("/api/disks/events").emit("disk.state", { type: "disk.state", disk: makeDisk({ state: awake }) }));
    await waitFor(() => expect(screen.getAllByText("Awake").length).toBeGreaterThan(0));
  });
});
