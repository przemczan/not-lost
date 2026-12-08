import type { DiskDetail, DiskLease } from "@notlost/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { formatTime } from "../ui/index.ts";
import { failingHealth, installEventSource, makeDisk, makePool, MockEventSource, unknownHealth } from "./test-helpers.ts";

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
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

describe("Disk › Overview", () => {
  beforeEach(installEventSource);
  afterEach(() => vi.useRealTimers());

  it("shows the header, tabs, details and space of an awake disk", async () => {
    mockApi(serve(makeDisk({ state: { ...awake, space: { sizeBytes: 2_000_000_000_000, allocatedBytes: 500_000_000_000, at: AT } } })));
    renderApp("/disks/d1");

    expect(await screen.findByRole("heading", { name: "Backup A" })).toBeTruthy();
    expect(screen.getByText("WD Elements 2TB · Pool tank")).toBeTruthy();
    const tabs = within(screen.getByRole("navigation", { name: "Disk sections" }));
    expect(tabs.getAllByRole("link").map((link) => link.textContent)).toEqual(["Overview", "Sync jobs", "Snapshots", "Files", "Settings"]);
    expect(tabs.getByRole("link", { name: "Overview" }).getAttribute("aria-current")).toBe("page");
    expect(tabs.getByRole("link", { name: "Files" }).getAttribute("href")).toBe("/disks/d1/files");
    expect(screen.getByText("1058:2621:WX12")).toBeTruthy();
    expect(screen.getByText("1234567890123456789")).toBeTruthy();
    expect(screen.getByText("Sleeps when the queue is empty")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Space" })).toBeTruthy();
    expect(screen.getByText("What keeps it awake")).toBeTruthy();
    expect((await screen.findByRole("link", { name: "7 days, 4 weeks, 6 months" })).getAttribute("href")).toBe("/disks/d1/snapshots");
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

    const card = within(await screen.findByRole("region", { name: "Pools" }));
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

  const inUseElsewhere = { code: "pool-in-use-elsewhere", message: "The pool was last used by nas-2.", at: AT } as const;

  it("imports the pool in use elsewhere, not the Disk's first, only after the tick", async () => {
    const calls = mockApi({
      ...serve(
        makeDisk({
          pools: [makePool(), makePool({ id: "p2", name: "media", guid: "2", problem: inUseElsewhere })],
          state: { problem: inUseElsewhere },
        }),
      ),
      "POST /api/pools/p2/import-anyway": accepted,
    });
    renderApp("/disks/d1");

    expect(await screen.findByText("The pool was last used by nas-2.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import anyway" }));
    const dialog = await screen.findByRole("dialog", { name: "Import the pool anyway?" });
    expect(within(dialog).getByText(/audit log/)).toBeTruthy();
    const confirm = within(dialog).getByRole<HTMLButtonElement>("button", { name: "Import anyway" });
    expect(confirm.disabled).toBe(true);

    fireEvent.click(within(dialog).getByRole("checkbox", { name: "No other system is using this pool" }));
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    await waitFor(() => expect(calls.find((call) => call.url === "/api/pools/p2/import-anyway")?.body).toBe('{"confirmed":true}'));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("shows a failed Import anyway inside its dialog, and forgets it on Cancel", async () => {
    mockApi({
      ...serve(makeDisk({ pools: [makePool({ problem: inUseElsewhere })], state: { problem: inUseElsewhere } })),
      "POST /api/pools/p1/import-anyway": () =>
        Response.json({ code: "not-applicable", message: "The pool is no longer in use elsewhere." }, { status: 409 }),
    });
    renderApp("/disks/d1");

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

  it("says an export failed and that the disk stays awake", async () => {
    mockApi(serve(makeDisk({ state: { ...awake, problem: { code: "export-failed", message: "The pool is busy.", at: AT } } })));
    renderApp("/disks/d1");

    expect(await screen.findByText(/The disk stays awake\. The pool is busy\./)).toBeTruthy();
    expect(screen.getAllByText("Export failed").length).toBeGreaterThan(0);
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

  it("says a locked disk is encrypted and that v1 doesn't unlock it", async () => {
    mockApi(serve(makeDisk({ state: { ...awake, problem: { code: "locked", message: "", at: AT } } })));
    renderApp("/disks/d1");

    expect(await screen.findByText("This disk is encrypted")).toBeTruthy();
    expect(screen.getByText(/doesn't unlock encrypted disks/)).toBeTruthy();
    expect(screen.getAllByText("Locked").length).toBeGreaterThan(0);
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

  it("shows Wake disk on Files while the disk is asleep", async () => {
    const calls = mockApi({ ...serve(makeDisk()), "POST /api/disks/d1/wake": accepted });
    renderApp("/disks/d1/files");

    expect(await screen.findByText("The disk is asleep")).toBeTruthy();
    fireEvent.click(button("Wake disk"));
    await waitFor(() => expect(calls.some((call) => call.url === "/api/disks/d1/wake")).toBe(true));
  });

  it("browses the files on Files when the disk is awake", async () => {
    mockApi({
      ...serve(makeDisk({ state: awake })),
      "GET /api/pools/p1/files": () =>
        Response.json({
          scope: { dataset: null },
          view: {},
          path: "",
          entries: [],
          page: 1,
          pageCount: 1,
          total: 0,
          truncated: false,
          notInSnapshot: false,
          inSnapshotBelow: [],
        }),
    });
    renderApp("/disks/d1/files");
    expect(await screen.findByText("This folder is empty")).toBeTruthy();
    expect(screen.queryByText("The disk is asleep")).toBeNull();
  });
});
