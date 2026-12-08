import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { installEventSource, makeDisk, makePool, makeTwoPools, summaryOf } from "./test-helpers.ts";

const base = { "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen };

const list =
  (...disks: ReturnType<typeof makeDisk>[]) =>
  () =>
    Response.json({ disks: disks.map(summaryOf) });

/** Opens the row menu of Backup A and picks `name`. */
function chooseFromRowMenu(name: string) {
  fireEvent.click(screen.getByRole("button", { name: "Actions for Backup A" }));
  fireEvent.click(screen.getByRole("menuitem", { name }));
}

describe("Disks", () => {
  beforeEach(installEventSource);

  it("lists the disks with their state, pool and space, and dashes for what is not known yet", async () => {
    const awake = makeDisk({
      id: "d1",
      label: "Backup A",
      state: {
        power: "awake",
        poolImported: true,
        space: { sizeBytes: 2_000_000_000_000, allocatedBytes: 500_000_000_000, at: "2026-12-07T10:00:00.000Z" },
      },
    });
    const problem = makeDisk({
      id: "d2",
      label: "Backup B",
      poolName: "vault",
      state: { power: "awake", problem: { code: "pool-in-use-elsewhere", message: "In use.", at: "2026-12-07T10:00:00.000Z" } },
    });
    const notImported = makeDisk({ id: "d3", label: "Backup C", state: { power: "awake", poolImported: false } });
    mockApi({ ...base, "GET /api/disks": list(awake, problem, notImported) });
    renderApp("/disks");

    const table = await screen.findByRole("table");
    expect(within(table).getByRole("link", { name: "Backup A" }).getAttribute("href")).toBe("/disks/d1");
    expect(within(table).getAllByText("WD Elements 2TB")).toHaveLength(3);
    expect(within(table).getAllByText("Awake")).toHaveLength(2);
    expect(within(table).getByText("Pool in use by another system")).toBeTruthy();
    expect(within(table).getByText("Pool not imported")).toBeTruthy();
    expect(within(table).getByText("vault")).toBeTruthy();
    expect(within(table).getByRole("progressbar")).toBeTruthy();
    expect(within(table).getAllByText("—").length).toBeGreaterThanOrEqual(9);
  });

  it("shows one line per pool, in partition order, with its place, its Mirror and its problem", async () => {
    const disk = makeDisk({
      id: "d1",
      pools: [
        makePool({
          id: "p2",
          name: "vault",
          layout: "mirror",
          members: [
            {
              diskId: "d1",
              diskLabel: "Backup A",
              partitionUuid: "u2",
              partitionNumber: 2,
              wholeDisk: false,
              vdevGuid: null,
              missingSince: null,
            },
            {
              diskId: "d2",
              diskLabel: "Backup B",
              partitionUuid: "u9",
              partitionNumber: 1,
              wholeDisk: false,
              vdevGuid: null,
              missingSince: null,
            },
          ],
          problem: { code: "pool-in-use-elsewhere", message: "In use.", at: "2026-12-07T10:00:00.000Z" },
        }),
        makePool({
          id: "p1",
          name: "tank",
          members: [
            {
              diskId: "d1",
              diskLabel: "Backup A",
              partitionUuid: "u1",
              partitionNumber: 1,
              wholeDisk: false,
              vdevGuid: null,
              missingSince: null,
            },
          ],
        }),
      ],
    });
    mockApi({ ...base, "GET /api/disks": list(disk, makeDisk({ id: "d3", label: "Backup C", poolName: "photos" })) });
    renderApp("/disks");

    const table = await screen.findByRole("table");
    const tank = within(table).getByRole("link", { name: "tank" });
    const vault = within(table).getByRole("link", { name: "vault" });
    expect(tank.getAttribute("href")).toBe("/pools/p1");
    expect(vault.getAttribute("href")).toBe("/pools/p2");
    expect(tank.compareDocumentPosition(vault) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(tank.parentElement?.textContent).toBe("tankPartition 1");
    expect(vault.parentElement?.textContent).toBe("vaultPartition 2Mirror with Backup BIn use elsewhere");
    expect(within(table).getByRole("link", { name: "photos" }).parentElement?.textContent).toBe("photosWhole disk");
  });

  it("says when a Mirror's other disk isn't added", async () => {
    const disk = makeDisk({
      pools: [
        makePool({
          layout: "mirror",
          members: [
            {
              diskId: "d1",
              diskLabel: "Backup A",
              partitionUuid: null,
              partitionNumber: null,
              wholeDisk: true,
              vdevGuid: "1",
              missingSince: null,
            },
            {
              diskId: null,
              diskLabel: null,
              partitionUuid: null,
              partitionNumber: null,
              wholeDisk: true,
              vdevGuid: "2",
              missingSince: null,
            },
          ],
          problem: { code: "pool-incomplete", message: "Incomplete.", at: "2026-12-07T10:00:00.000Z" },
        }),
      ],
    });
    mockApi({ ...base, "GET /api/disks": list(disk) });
    renderApp("/disks");

    const table = await screen.findByRole("table");
    const tank = within(table).getByRole("link", { name: "tank" });
    expect(tank.parentElement?.textContent).toBe("tankWhole diskMirror, other disk not addedIncomplete");
  });

  it("shows each power state", async () => {
    mockApi({
      ...base,
      "GET /api/disks": list(
        makeDisk({ id: "a", label: "A", state: { power: "asleep" } }),
        makeDisk({ id: "b", label: "B", state: { power: "waking" } }),
        makeDisk({ id: "c", label: "C", state: { power: "going-to-sleep" } }),
        makeDisk({ id: "d", label: "D", state: { power: "not-found" } }),
      ),
    });
    renderApp("/disks");
    await screen.findByRole("table");
    for (const text of ["Asleep", "Waking", "Going to sleep", "Not found"]) expect(screen.getByText(text)).toBeTruthy();
  });

  it("opens a one-pool disk's files, snapshots and settings from the row menu", async () => {
    mockApi({ ...base, "GET /api/disks": list(makeDisk()) });
    const router = renderApp("/disks");
    await screen.findByRole("table");

    fireEvent.click(screen.getByRole("button", { name: "Actions for Backup A" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Browse files", "View snapshots", "Settings"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Browse files" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pools/p1/files"));

    await act(() => router.navigate("/disks"));
    chooseFromRowMenu("View snapshots");
    await waitFor(() => expect(router.state.location.pathname).toBe("/pools/p1/snapshots"));

    await act(() => router.navigate("/disks"));
    chooseFromRowMenu("Settings");
    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/d1/settings"));
  });

  it("opens each pool of a two-pool disk from the row menu, with no Browse files", async () => {
    mockApi({ ...base, "GET /api/disks": list(makeDisk({ pools: makeTwoPools() })) });
    const router = renderApp("/disks");
    await screen.findByRole("table");

    fireEvent.click(screen.getByRole("button", { name: "Actions for Backup A" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Open tank", "Open media", "Settings"]);
    expect(screen.queryByRole("menuitem", { name: "Browse files" })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open media" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pools/p2"));

    await act(() => router.navigate("/disks"));
    fireEvent.click(screen.getByRole("button", { name: "Actions for Backup A" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Open tank" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pools/p1"));
  });

  it("offers Add disk when there are no disks", async () => {
    mockApi({ ...base, "GET /api/disks": () => Response.json({ disks: [] }) });
    const router = renderApp("/disks");

    expect(await screen.findByText("No disks yet")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(
      within(screen.getByText("No disks yet").parentElement?.parentElement ?? document.body).getByRole("button", { name: "Add disk" }),
    );
    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/new"));
  });

  it("offers Prepare a disk in the header and when there are no disks", async () => {
    mockApi({ ...base, "GET /api/disks": () => Response.json({ disks: [] }) });
    const router = renderApp("/disks");

    expect(await screen.findByText("Add a disk that already has a ZFS pool, or prepare a new one.")).toBeTruthy();
    const buttons = screen.getAllByRole("button", { name: "Prepare a disk" });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1] ?? document.body);
    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/prepare"));
  });

  it("keeps the header while loading", async () => {
    mockApi({ ...base, "GET /api/disks": () => new Promise<Response>(() => undefined) });
    renderApp("/disks");

    expect(await screen.findByText("Loading disks…")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Disks" })).toBeTruthy();
  });

  it("keeps showing the disks when a later load fails", async () => {
    let answers = 0;
    const calls = mockApi({
      ...base,
      "GET /api/disks": () =>
        ++answers === 1
          ? Response.json({ disks: [summaryOf(makeDisk())] })
          : Response.json({ code: "internal", message: "The database is busy." }, { status: 500 }),
    });
    const router = renderApp("/disks");

    await screen.findByRole("table");
    // Coming back to Disks loads the list again; this time it fails.
    await act(() => router.navigate("/disks/d1/settings"));
    await act(() => router.navigate("/disks"));
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/disks").length).toBe(2));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.queryByText("The database is busy.")).toBeNull();
  });

  it("shows an error and loads again on Try again", async () => {
    let answers = 0;
    mockApi({
      ...base,
      "GET /api/disks": () =>
        ++answers === 1
          ? Response.json({ code: "internal", message: "The database is busy." }, { status: 500 })
          : Response.json({ disks: [summaryOf(makeDisk())] }),
    });
    renderApp("/disks");

    expect(await screen.findByText("The database is busy.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("table")).toBeTruthy();
  });
});
