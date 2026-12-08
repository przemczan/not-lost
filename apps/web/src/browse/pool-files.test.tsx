import type { FileListingPage, PoolDetail, SnapshotSummary } from "@notlost/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  installEventSource,
  makePoolDetail,
  makeRun,
  makeRunPage,
  mockApi,
  noUnseen,
  renderApp,
  signedIn,
  type FetchCall,
} from "../../test/index.ts";
import { formatClock, formatTime } from "../ui/index.ts";
import { notDownloadableMessages } from "./browse-labels.ts";
import { listingUrl, scopeRoot, type BrowseLocation } from "./browse-queries.ts";
import { makeDataset, makeEntry, makeFolder, makeListing, makeRunningRun } from "./test-helpers.ts";

type Answers = Parameters<typeof mockApi>[0];

const tank = makePoolDetail({ state: "imported" });
const LEASE_END = "2026-12-07T14:05:00.000Z";
const browsingPool = makePoolDetail({
  state: "imported",
  leases: [{ id: "l1", kind: "browse", holderId: "b1", expiresAt: LEASE_END, keepAwake: true }],
});

const snapshot: SnapshotSummary = {
  name: "notlost-manual-20261206T090000Z",
  datasets: ["tank"],
  label: "Before upgrade",
  kind: "manual",
  createdAt: "2026-12-06T09:00:00.000Z",
  usedBytes: 1_000,
  referencedBytes: 1_000,
  protection: "none",
  beingViewed: false,
  actions: ["remove", "protect"],
};

/** sanoid's snapshot, held by the dataset tank/projects only. */
const autosnap: SnapshotSummary = {
  ...snapshot,
  name: "autosnap_2026-12-01_00:00:01_monthly",
  datasets: ["tank/projects"],
  label: null,
  kind: "other",
  createdAt: "2026-12-01T00:00:01.000Z",
  actions: ["protect"],
};

const PROJECTS = "tank/projects";
const datasets = [
  makeDataset("tank", { snapshotCount: 1 }),
  makeDataset(PROJECTS, { snapshotCount: 1 }),
  makeDataset("tank/vm", { type: "zvol", mountpoint: null, browsable: false }),
];

const at = (location: Partial<BrowseLocation> = {}) =>
  listingUrl("p1", { dataset: undefined, snapshot: undefined, path: "", page: 1, ...location });
const inProjects = (location: Partial<BrowseLocation> = {}) => at({ dataset: PROJECTS, ...location });
const json =
  (body: unknown, status = 200) =>
  () =>
    Response.json(body, { status });
const refusal = (code: string, status: number, message = `Refused: ${code}.`) => json({ code, message }, status);

const rootEntries = [
  makeFolder("Photos"),
  makeFolder("projects", { type: "dataset" }),
  makeEntry({ name: "latest", type: "symlink", sizeBytes: null, linkTarget: "Photos/2026", downloadable: false, reason: "symlink" }),
  makeEntry({ name: "fifo", type: "special", sizeBytes: null, downloadable: false, reason: "special" }),
  makeEntry({ name: "secret.txt", error: { code: "EACCES" }, sizeBytes: null, downloadable: false, reason: "unreadable" }),
  makeEntry({ name: "caf�.txt", displayName: "caf\\xe9.txt", downloadable: false, reason: "not-utf8" }),
  makeEntry({ name: "notes.txt" }),
];

function api(extra: Answers = {}, pool: PoolDetail = tank) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/pools/p1": json(pool),
    "GET /api/pools/p1/status": json({ status: null }),
    "GET /api/pools/p1/snapshots": json({ scope: { dataset: null }, snapshots: [snapshot, autosnap] }),
    "GET /api/pools/p1/snapshots?dataset=tank%2Fprojects": json({ scope: { dataset: PROJECTS }, snapshots: [autosnap] }),
    "GET /api/pools/p1/datasets": json({ datasets }),
    "GET /api/disks/d1/queue": json({ running: null, queued: [] }),
    "GET /api/runs?filter=active&poolId=p1&page=1": json(makeRunPage()),
    "GET /api/schedules/upcoming": json({ timeZone: "UTC", runs: [] }),
    [`GET ${at()}`]: json(makeListing(rootEntries)),
    ...extra,
  });
}

const listingCalls = (calls: FetchCall[]) => calls.filter((call) => call.method === "GET" && call.url.startsWith("/api/pools/p1/files?"));
const rowOf = (text: string) => {
  const row = within(screen.getByRole("table", { name: "Files" }))
    .getByText(text)
    .closest("tr");
  if (row === null) throw new Error(`No row shows ${text}.`);
  return within(row);
};
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const scopePicker = () => screen.getByRole("combobox", { name: "Scope" });
const snapshotItem = (item: SnapshotSummary) =>
  [formatTime(item.createdAt), item.label, item.name].filter((part) => part !== null).join(" · ");
/** The path's breadcrumbs, not the app's own in the top bar. */
const crumbs = () => within(within(screen.getByRole("region", { name: "Files" })).getByRole("navigation", { name: "Breadcrumb" }));

/** Page `number` of 3 of a large folder, with one file on it. */
const largePage = (number: number): FileListingPage =>
  makeListing([makeEntry({ name: `file-${number}.txt` })], { page: number, pageCount: 3, total: 1_200 });

describe("Pool › Files", () => {
  beforeEach(installEventSource);

  it("lists the live view: names, types, sizes and times, with links, badges and escaped names", async () => {
    const calls = api();
    renderApp("/pools/p1/files");

    const table = await screen.findByRole("table", { name: "Files" });
    expect(listingCalls(calls).map((call) => call.url)).toEqual(["/api/pools/p1/files?path=&page=1"]);
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent),
    ).toEqual(["Name", "Type", "Size", "Modified", "Download"]);
    expect(button("View: Live")).toBeTruthy();
    expect(crumbs().getByText("tank").getAttribute("aria-current")).toBe("page");

    expect(rowOf("Photos").getByRole("link", { name: "Photos" }).getAttribute("href")).toBe("/pools/p1/files?path=Photos");
    expect(rowOf("Photos").getByText("Folder")).toBeTruthy();
    expect(rowOf("projects").getByRole("link", { name: "projects" })).toBeTruthy();
    expect(rowOf("projects").getByText("Folder")).toBeTruthy();
    expect(rowOf("latest").getByText("→ Photos/2026")).toBeTruthy();
    expect(rowOf("latest").getByText("Symbolic link")).toBeTruthy();
    expect(rowOf("fifo").getAllByText("Special file")).toHaveLength(2);
    expect(rowOf("secret.txt").getByText("Unreadable: EACCES")).toBeTruthy();
    expect(rowOf("caf\\xe9.txt").getByText("File")).toBeTruthy();

    const notes = rowOf("notes.txt");
    expect(notes.getByText("2.4 KB")).toBeTruthy();
    expect(notes.getByText(formatTime("2026-12-01T09:30:00.000Z"))).toBeTruthy();
    const download = notes.getByRole("link", { name: "Download notes.txt" });
    expect(download.getAttribute("href")).toBe("/api/pools/p1/files/download?path=notes.txt");
    expect(download.hasAttribute("download")).toBe(true);
    // Folders open instead: they have no Download.
    expect(rowOf("Photos").queryByRole("button", { name: /Download/ })).toBeNull();
  });

  it("disables Download on what can't be downloaded, and the tooltip says why", async () => {
    api();
    renderApp("/pools/p1/files");
    await screen.findByRole("table", { name: "Files" });

    const reasons = { latest: "symlink", fifo: "special", "secret.txt": "unreadable", "caf\\xe9.txt": "not-utf8" } as const;
    for (const [name, reason] of Object.entries(reasons)) {
      const disabled = button(`Download ${name}`);
      expect(disabled.disabled).toBe(true);
      const tooltip = document.getElementById(disabled.getAttribute("aria-describedby") ?? "");
      expect(tooltip?.textContent).toBe(notDownloadableMessages[reason]);
    }
  });

  it("keeps a name that isn't UTF-8 apart from a UTF-8 name spelled like its escape", async () => {
    const reactErrors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    api({
      [`GET ${at()}`]: json(
        makeListing([
          makeEntry({ name: "caf�.txt", displayName: "caf\\xe9.txt", downloadable: false, reason: "not-utf8" }),
          makeEntry({ name: "caf\\xe9.txt" }),
        ]),
      ),
    });
    renderApp("/pools/p1/files");
    await screen.findByRole("table", { name: "Files" });

    expect(screen.getAllByText("caf\\xe9.txt")).toHaveLength(2);
    expect(reactErrors.mock.calls.flat().join(" ")).not.toMatch(/same key/);
    reactErrors.mockRestore();
  });

  it("opens a folder, follows the breadcrumbs back, and Back works", async () => {
    const calls = api({
      [`GET ${at({ path: "Photos" })}`]: json(makeListing([makeFolder("2026")], { path: "Photos" })),
      [`GET ${at({ path: "Photos/2026" })}`]: json(makeListing([makeEntry({ name: "beach.jpg" })], { path: "Photos/2026" })),
    });
    const router = renderApp("/pools/p1/files");
    await screen.findByRole("table", { name: "Files" });

    fireEvent.click(screen.getByRole("link", { name: "Photos" }));
    fireEvent.click(await screen.findByRole("link", { name: "2026" }));
    await screen.findByText("beach.jpg");
    expect(router.state.location.search).toBe("?path=Photos%2F2026");
    expect(listingCalls(calls).at(-1)?.url).toBe("/api/pools/p1/files?path=Photos%2F2026&page=1");
    expect(crumbs().getByText("2026").getAttribute("aria-current")).toBe("page");
    expect(crumbs().getByRole("link", { name: "Photos" }).getAttribute("href")).toBe("/pools/p1/files?path=Photos");
    // Downloads inside a folder carry its path.
    expect(screen.getByRole("link", { name: "Download beach.jpg" }).getAttribute("href")).toBe(
      "/api/pools/p1/files/download?path=Photos%2F2026%2Fbeach.jpg",
    );

    fireEvent.click(crumbs().getByRole("link", { name: "tank" }));
    await screen.findByText("notes.txt");
    expect(router.state.location.search).toBe("");

    await act(() => router.navigate(-1));
    expect(await screen.findByText("beach.jpg")).toBeTruthy();
  });

  it("switches to a snapshot from the View menu, then back to live", async () => {
    const inSnapshot = at({ snapshot: snapshot.name });
    const calls = api({
      [`GET ${inSnapshot}`]: json(makeListing([makeEntry({ name: "old.txt" })], { view: { snapshot: snapshot.name } })),
    });
    const router = renderApp("/pools/p1/files");
    await screen.findByRole("table", { name: "Files" });

    fireEvent.click(button("View: Live"));
    // The whole pool lists every name on the pool, Other ones included.
    expect(screen.getByRole("menuitem", { name: snapshotItem(autosnap) })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: `${formatTime(snapshot.createdAt)} · Before upgrade · ${snapshot.name}` }));

    expect(await screen.findByText("old.txt")).toBeTruthy();
    expect(router.state.location.search).toBe(`?snapshot=${snapshot.name}`);
    expect(listingCalls(calls).at(-1)?.url).toBe(`/api/pools/p1/files?snapshot=${snapshot.name}&path=&page=1`);
    expect(button("View: Before upgrade")).toBeTruthy();
    const strip = screen.getByText("Snapshot view").closest<HTMLElement>("[role=status]");
    expect(strip?.textContent).toContain(snapshot.name);
    expect(screen.getByRole("link", { name: "Download old.txt" }).getAttribute("href")).toBe(
      `/api/pools/p1/files/download?snapshot=${snapshot.name}&path=old.txt`,
    );

    fireEvent.click(button("Back to live"));
    expect(await screen.findByText("notes.txt")).toBeTruthy();
    expect(router.state.location.search).toBe("");
    expect(screen.queryByText("Snapshot view")).toBeNull();
  });

  it("says when the folder's dataset has no such snapshot, and none below it has", async () => {
    api({ [`GET ${at({ snapshot: snapshot.name })}`]: json(makeListing([], { notInSnapshot: true })) });
    const router = renderApp(`/pools/p1/files?snapshot=${snapshot.name}`);

    expect(await screen.findByText("Not in this snapshot")).toBeTruthy();
    expect(screen.getByText(/No dataset below it has this snapshot either/)).toBeTruthy();
    expect(screen.queryByText("This folder is empty")).toBeNull();
    fireEvent.click(within(screen.getByRole("region", { name: "Files" })).getByRole("button", { name: "Back to live" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
  });

  it("offers the datasets below that hold the snapshot, each opening at its path in the same view", async () => {
    const below = [{ dataset: PROJECTS, path: "projects" }];
    const calls = api({
      [`GET ${at({ snapshot: autosnap.name })}`]: json(
        makeListing([], { view: { snapshot: autosnap.name }, notInSnapshot: true, inSnapshotBelow: below }),
      ),
      [`GET ${at({ snapshot: autosnap.name, path: "projects" })}`]: json(
        makeListing([makeEntry({ name: "plan.md" })], { view: { snapshot: autosnap.name }, path: "projects" }),
      ),
    });
    const router = renderApp(`/pools/p1/files?snapshot=${autosnap.name}`);

    expect(await screen.findByText("Not in this snapshot")).toBeTruthy();
    expect(screen.getByText(/These datasets below it do/)).toBeTruthy();
    fireEvent.click(within(screen.getByRole("region", { name: "Files" })).getByRole("button", { name: "projects" }));

    expect(await screen.findByText("plan.md")).toBeTruthy();
    expect(router.state.location.search).toBe(`?${new URLSearchParams({ snapshot: autosnap.name, path: "projects" }).toString()}`);
    expect(listingCalls(calls).at(-1)?.url).toBe(at({ snapshot: autosnap.name, path: "projects" }));
  });

  it("browses a dataset scope from the address: its root, its own snapshots and its downloads", async () => {
    const calls = api({
      [`GET ${inProjects()}`]: json(makeListing([makeFolder("src"), makeEntry({ name: "plan.md" })], { scope: { dataset: PROJECTS } })),
      [`GET ${inProjects({ snapshot: autosnap.name })}`]: json(
        makeListing([makeEntry({ name: "old-plan.md" })], { scope: { dataset: PROJECTS }, view: { snapshot: autosnap.name } }),
      ),
    });
    const router = renderApp("/pools/p1/files?dataset=tank%2Fprojects");

    await screen.findByText("plan.md");
    expect(listingCalls(calls).map((call) => call.url)).toEqual(["/api/pools/p1/files?dataset=tank%2Fprojects&path=&page=1"]);
    expect(scopePicker().textContent).toBe("projects");
    expect(crumbs().getByText("projects").getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "src" }).getAttribute("href")).toBe("/pools/p1/files?dataset=tank%2Fprojects&path=src");
    expect(screen.getByRole("link", { name: "Download plan.md" }).getAttribute("href")).toBe(
      "/api/pools/p1/files/download?dataset=tank%2Fprojects&path=plan.md",
    );

    // The View menu lists the dataset's own snapshots only.
    fireEvent.click(button("View: Live"));
    expect(screen.queryByRole("menuitem", { name: snapshotItem(snapshot) })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: snapshotItem(autosnap) }));

    expect(await screen.findByText("old-plan.md")).toBeTruthy();
    expect(router.state.location.search).toBe(`?${new URLSearchParams({ dataset: PROJECTS, snapshot: autosnap.name }).toString()}`);
    const strip = screen.getByText("Snapshot view").closest<HTMLElement>("[role=status]");
    expect(strip?.textContent).toContain(`${PROJECTS}@${autosnap.name}`);
    expect(screen.getByRole("link", { name: "Download old-plan.md" }).getAttribute("href")).toBe(
      `/api/pools/p1/files/download?${new URLSearchParams({ dataset: PROJECTS, snapshot: autosnap.name, path: "old-plan.md" }).toString()}`,
    );
  });

  it("switches scope from the picker, opening its root live, and offers only browsable datasets", async () => {
    api({
      [`GET ${at({ snapshot: snapshot.name, path: "Photos" })}`]: json(makeListing([makeEntry({ name: "beach.jpg" })], { path: "Photos" })),
      [`GET ${inProjects()}`]: json(makeListing([makeEntry({ name: "plan.md" })], { scope: { dataset: PROJECTS } })),
    });
    const router = renderApp(`/pools/p1/files?snapshot=${snapshot.name}&path=Photos`);
    await screen.findByText("beach.jpg");

    fireEvent.click(scopePicker());
    // The label is the option's first titled line; the volume tank/vm isn't offered.
    expect(screen.getAllByRole("option").map((option) => option.querySelector("[title]")?.getAttribute("title"))).toEqual([
      "Whole pool",
      "tank",
      "projects",
    ]);
    fireEvent.click(screen.getByRole("option", { name: /^projects/ }));

    expect(await screen.findByText("plan.md")).toBeTruthy();
    expect(router.state.location.search).toBe("?dataset=tank%2Fprojects");
    expect(screen.queryByText("Snapshot view")).toBeNull();

    fireEvent.click(scopePicker());
    fireEvent.click(screen.getByRole("option", { name: /^Whole pool/ }));
    expect(await screen.findByText("notes.txt")).toBeTruthy();
    expect(router.state.location.search).toBe("");
  });

  it("offers Browse dataset on a dataset folder of the whole pool, live when the dataset lacks the snapshot", async () => {
    api({
      [`GET ${at({ snapshot: snapshot.name })}`]: json(makeListing(rootEntries, { view: { snapshot: snapshot.name } })),
      [`GET ${inProjects()}`]: json(makeListing([makeEntry({ name: "plan.md" })], { scope: { dataset: PROJECTS } })),
    });
    const router = renderApp(`/pools/p1/files?snapshot=${snapshot.name}`);
    await screen.findByText("notes.txt");

    expect(rowOf("projects").getByText("Dataset")).toBeTruthy();
    expect(rowOf("Photos").queryByRole("button", { name: /Browse dataset/ })).toBeNull();
    fireEvent.click(rowOf("projects").getByRole("button", { name: "Browse dataset projects" }));

    expect(await screen.findByText("plan.md")).toBeTruthy();
    expect(router.state.location.search).toBe("?dataset=tank%2Fprojects");
    // A dataset scope has no Browse dataset.
    expect(screen.queryByRole("button", { name: /Browse dataset/ })).toBeNull();
  });

  it("keeps the snapshot on Browse dataset when the dataset holds it", async () => {
    api({
      [`GET ${at({ snapshot: autosnap.name })}`]: json(makeListing(rootEntries, { view: { snapshot: autosnap.name } })),
      [`GET ${inProjects({ snapshot: autosnap.name })}`]: json(
        makeListing([makeEntry({ name: "old-plan.md" })], { scope: { dataset: PROJECTS }, view: { snapshot: autosnap.name } }),
      ),
    });
    const router = renderApp(`/pools/p1/files?snapshot=${autosnap.name}`);
    await screen.findByText("notes.txt");
    // The snapshots load alongside: Browse dataset looks up which datasets hold the one shown.
    await waitFor(() => expect(screen.getByText("Snapshot view").closest("[role=status]")?.textContent).toContain("taken"));

    fireEvent.click(rowOf("projects").getByRole("button", { name: "Browse dataset projects" }));
    expect(await screen.findByText("old-plan.md")).toBeTruthy();
    expect(router.state.location.search).toBe(`?${new URLSearchParams({ dataset: PROJECTS, snapshot: autosnap.name }).toString()}`);
  });

  it.each([
    ["dataset-not-found", 404, "The dataset is gone"],
    ["not-browsable", 409, "The dataset can't be browsed"],
  ])("says when the dataset scope answers %s, with Show the whole pool", async (code, status, title) => {
    api({ [`GET ${at({ dataset: "tank/old" })}`]: refusal(code, status) });
    const router = renderApp("/pools/p1/files?dataset=tank%2Fold");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(title);
    expect(alert.textContent).toContain("tank/old");
    fireEvent.click(within(alert).getByRole("button", { name: "Show the whole pool" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(await screen.findByText("notes.txt")).toBeTruthy();
  });

  it("shows the host's error with Back to live when snapshots can't be opened", async () => {
    const message = "cannot open '.zfs': snapdir is hidden";
    api({ [`GET ${at({ snapshot: snapshot.name })}`]: refusal("host-error", 502, message) });
    const router = renderApp(`/pools/p1/files?snapshot=${snapshot.name}`);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't open the snapshot");
    expect(alert.textContent).toContain(message);
    fireEvent.click(within(alert).getByRole("button", { name: "Back to live" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(await screen.findByText("notes.txt")).toBeTruthy();
  });

  it("offers Wake pool while the pool isn't imported, without listing or waking it", async () => {
    const calls = api({ "POST /api/pools/p1/wake": () => new Response(null, { status: 202 }) }, makePoolDetail());
    renderApp("/pools/p1/files");

    expect(await screen.findByText("Wake the pool to list its files")).toBeTruthy();
    expect(listingCalls(calls)).toHaveLength(0);
    expect(calls.some((call) => call.method === "POST")).toBe(false);
    // The header's Wake pool, then the card's.
    const [, wake] = screen.getAllByRole("button", { name: "Wake pool" });
    if (wake === undefined) throw new Error("No Wake pool in the card.");
    fireEvent.click(wake);
    await waitFor(() => expect(calls.some((call) => call.method === "POST" && call.url === "/api/pools/p1/wake")).toBe(true));
  });

  it("shows the wake card when the listing answers asleep", async () => {
    api({ [`GET ${at()}`]: refusal("asleep", 409) });
    renderApp("/pools/p1/files");
    expect(await screen.findByText("Wake the pool to list its files")).toBeTruthy();
  });

  it("lists a second pool of the same disk from its own routes, with its name as the root crumb", async () => {
    const media = makePoolDetail({ id: "p2", name: "media", state: "imported" });
    const calls = api({
      "GET /api/pools/p2": json(media),
      "GET /api/pools/p2/status": json({ status: null }),
      "GET /api/pools/p2/datasets": json({ datasets: [makeDataset("media")] }),
      "GET /api/pools/p2/snapshots": json({ scope: { dataset: null }, snapshots: [] }),
      "GET /api/runs?filter=active&poolId=p2&page=1": json(makeRunPage()),
      [`GET ${listingUrl("p2", scopeRoot(undefined))}`]: json(makeListing([makeEntry({ name: "movie.mkv" })])),
    });
    renderApp("/pools/p2/files");

    expect(await screen.findByText("movie.mkv")).toBeTruthy();
    expect(crumbs().getByText("media").getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Download movie.mkv" }).getAttribute("href")).toBe(
      "/api/pools/p2/files/download?path=movie.mkv",
    );
    const browse = calls.filter((call) => call.url.startsWith("/api/pools/") && /\/(files|datasets|snapshots)/.test(call.url));
    expect(browse.length).toBeGreaterThan(0);
    expect(browse.every((call) => call.url.startsWith("/api/pools/p2/"))).toBe(true);
    expect(calls.some((call) => call.url.startsWith("/api/pools/p1/"))).toBe(false);
  });

  it("says files may change while a run copies, asking for this pool's runs only, with View run", async () => {
    const calls = api({ "GET /api/runs?filter=active&poolId=p1&page=1": json(makeRunPage([makeRunningRun()])) });
    renderApp("/pools/p1/files");

    expect(await screen.findByText("A run is in progress")).toBeTruthy();
    expect(screen.getByText(/files may change while the run copies/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "View run" }).getAttribute("href")).toBe("/runs/r1");
    const asked = calls.filter((call) => call.method === "GET" && call.url.startsWith("/api/runs?"));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((call) => new URL(call.url, "http://x").searchParams.get("poolId") === "p1")).toBe(true);
  });

  it("shows no run alert when the pool has no running run", async () => {
    api({ "GET /api/runs?filter=active&poolId=p1&page=1": json(makeRunPage([makeRun({ status: "queued", step: "queued" })])) });
    renderApp("/pools/p1/files");
    await screen.findByRole("table", { name: "Files" });
    expect(screen.queryByText("A run is in progress")).toBeNull();
  });

  it("shows until when the session keeps the pool awake, and End browsing ends it", async () => {
    const calls = api({ "DELETE /api/pools/p1/browse-session": () => new Response(null, { status: 204 }) }, browsingPool);
    renderApp("/pools/p1/files");
    await screen.findByRole("table", { name: "Files" });

    expect(screen.getByText(`Keeps the pool awake until ${formatClock(LEASE_END)}.`)).toBeTruthy();
    fireEvent.click(button("End browsing"));

    expect(await screen.findByText("Browsing ended")).toBeTruthy();
    const ended = calls.filter((call) => call.method === "DELETE");
    expect(ended.map((call) => call.url)).toEqual(["/api/pools/p1/browse-session"]);
    expect(ended[0]?.headers.get("X-NotLost-Request")).toBe("1");
    const listed = listingCalls(calls).length;

    fireEvent.click(button("Browse again"));
    expect(await screen.findByText("notes.txt")).toBeTruthy();
    expect(listingCalls(calls)).toHaveLength(listed + 1);
  });

  it("shows the session ended state when a listing answers session-ended", async () => {
    let answer = refusal("session-ended", 409);
    const calls = api({ [`GET ${at()}`]: () => answer() });
    renderApp("/pools/p1/files");

    expect(await screen.findByText("Browsing ended")).toBeTruthy();
    answer = json(makeListing(rootEntries));
    fireEvent.click(button("Browse again"));
    expect(await screen.findByText("notes.txt")).toBeTruthy();
    expect(listingCalls(calls)).toHaveLength(2);
  });

  it("says when a folder is over the listing limit", async () => {
    api({ [`GET ${at()}`]: json(makeListing(rootEntries, { truncated: true, total: 50_000, pageCount: 100 })) });
    renderApp("/pools/p1/files");

    expect(await screen.findByText("Over the listing limit")).toBeTruthy();
    expect(screen.getByText(/the first 50,000 are shown, unsorted/)).toBeTruthy();
  });

  it("says when a folder is empty", async () => {
    api({ [`GET ${at()}`]: json(makeListing([])) });
    renderApp("/pools/p1/files");
    expect(await screen.findByText("This folder is empty")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Files" })).toBeNull();
  });

  it("says a locked pool isn't browsable", async () => {
    api({ [`GET ${at()}`]: refusal("locked", 409) });
    renderApp("/pools/p1/files");
    expect(await screen.findByText("The pool is locked")).toBeTruthy();
    expect(screen.getByText(/locked, not browsable/)).toBeTruthy();
  });

  it("shows the loading state while the folder loads", async () => {
    api({ [`GET ${at()}`]: () => new Promise<Response>(() => undefined) });
    renderApp("/pools/p1/files");
    expect(await screen.findByText("Loading files…")).toBeTruthy();
  });

  it("shows an error with Try again", async () => {
    let answer = refusal("timed-out", 504, "The pool didn't answer in time.");
    const calls = api({ [`GET ${at()}`]: () => answer() });
    renderApp("/pools/p1/files");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't load the files");
    expect(alert.textContent).toContain("The pool didn't answer in time.");
    answer = json(makeListing(rootEntries));
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("notes.txt")).toBeTruthy();
    expect(listingCalls(calls)).toHaveLength(2);
  });

  it("pages through a large folder", async () => {
    const calls = api({ [`GET ${at()}`]: json(largePage(1)), [`GET ${at({ page: 2 })}`]: json(largePage(2)) });
    const router = renderApp("/pools/p1/files");

    await screen.findByText("file-1.txt");
    expect(screen.getByText("1,200 entries · Page 1 of 3")).toBeTruthy();
    expect(button("Previous").disabled).toBe(true);
    fireEvent.click(button("Next"));

    expect(await screen.findByText("file-2.txt")).toBeTruthy();
    expect(router.state.location.search).toBe("?page=2");
    expect(listingCalls(calls).at(-1)?.url).toBe("/api/pools/p1/files?path=&page=2");
    expect(button("Previous").disabled).toBe(false);
  });
});
