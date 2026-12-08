import type { PoolDetail, SnapshotSummary } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  installEventSource,
  makePoolDetail,
  makeTwoPools,
  mockApi,
  noUnseen,
  renderApp,
  signedIn,
  type FetchCall,
} from "../../test/index.ts";
import { formatTime } from "../ui/index.ts";
import { USED_HINT } from "./pool-snapshots.tsx";
import { makeDataset, makeRemovalPreview, makeSnapshot, retention } from "./test-helpers.ts";

type Answers = Parameters<typeof mockApi>[0];

const importedPool = makePoolDetail({ state: "imported" });

const auto = makeSnapshot({ datasets: ["tank", "tank/backups"] });
const manual = makeSnapshot({
  name: "notlost-manual-20261206T090000Z",
  label: "Before upgrade",
  kind: "manual",
  createdAt: "2026-12-06T09:00:00.000Z",
});
const held = makeSnapshot({ name: "notlost-auto-20261205T100000Z", protection: "protected", actions: ["unprotect"] });
const partly = makeSnapshot({
  name: "notlost-auto-20261204T120000Z",
  datasets: ["tank/backups", "tank/backups/photos"],
  protection: "partly-protected",
  actions: ["protect"],
});
const viewed = makeSnapshot({ name: "notlost-auto-20261204T100000Z", beingViewed: true, actions: ["protect"] });
const foreignHold = makeSnapshot({ name: "notlost-auto-20261203T100000Z", protection: "other-tag", actions: [] });
const other = makeSnapshot({
  name: "autosnap_2026-12-01_00:00:01_monthly",
  kind: "other",
  datasets: ["tank/backups", "tank/pve"],
});
const heldOther = makeSnapshot({
  name: "autosnap_2026-01-01_00:00:01_yearly",
  kind: "other",
  protection: "protected",
  actions: ["unprotect"],
});
const all = [auto, manual, held, partly, viewed, foreignHold, other, heldOther];

const backupsOwn = { days: 7, weeks: 4, months: 12, years: 3 };
const datasets = [
  makeDataset("tank", { snapshotCount: 3 }),
  makeDataset("tank/backups", {
    snapshotCount: 41,
    retention: { source: "own", from: null, policy: backupsOwn },
    jobs: [{ id: "j1", name: "Home backups" }],
  }),
  makeDataset("tank/backups/photos", { snapshotCount: 38, retention: { source: "parent", from: "tank/backups", policy: backupsOwn } }),
  makeDataset("tank/pve", { snapshotCount: 14 }),
  makeDataset("tank/pve/vm-101-disk-0", { type: "zvol", mountpoint: null, browsable: false, snapshotCount: 14 }),
];
const BACKUPS = "/api/pools/p1/snapshots?dataset=tank%2Fbackups";

const backupsAuto = makeSnapshot({ datasets: ["tank/backups"] });
const backupsOther = makeSnapshot({ name: "autosnap_2026-12-06_00:00:01_daily", kind: "other", datasets: ["tank/backups"] });

const listOf =
  (dataset: string | null, ...snapshots: SnapshotSummary[]) =>
  () =>
    Response.json({ scope: { dataset }, snapshots });

function api(extra: Answers = {}, pool: PoolDetail = importedPool) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/pools/p1": () => Response.json(pool),
    "GET /api/pools/p1/snapshots": listOf(null, ...all),
    [`GET ${BACKUPS}`]: listOf("tank/backups", backupsAuto, backupsOther),
    "GET /api/pools/p1/datasets": () => Response.json({ datasets }),
    "GET /api/pools/p1/retention": retention({}, [{ path: "backups", policy: backupsOwn }]),
    ...extra,
  });
}

const posts = (calls: FetchCall[], url: string) =>
  calls.filter((call) => call.method !== "GET" && call.url === url).map((call) => JSON.parse(call.body ?? "null") as unknown);
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const checkbox = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name: `Select ${name}` });
/** The table row of a snapshot, by its name. */
function rowOf(name: string) {
  const row = screen.getByText(name).closest("tr");
  if (row === null) throw new Error(`No row shows ${name}.`);
  return within(row);
}
const results =
  (...list: { dataset?: string; name: string; ok: boolean; message: string | null }[]) =>
  () =>
    Response.json({ results: list.map((result) => ({ dataset: "tank", ...result })) });

/** Opens a SelectMenu and chooses the option whose first line is `label`. */
function choose(menu: HTMLElement, label: string) {
  fireEvent.click(menu);
  const option = screen.getAllByRole("option").find((item) => item.querySelector("span span")?.textContent === label);
  if (option === undefined) throw new Error(`No option ${label}.`);
  fireEvent.click(option);
}
const scopePicker = () => screen.getByRole("combobox", { name: "Scope" });

/** Opens Pool › Snapshots in the scope of `tank/backups`. */
async function openBackups(extra: Answers = {}) {
  const calls = api(extra);
  const router = renderApp("/pools/p1/snapshots?dataset=tank%2Fbackups");
  await screen.findByRole("table", { name: "Snapshots" });
  await screen.findByText("Keeps 7 days, 4 weeks, 12 months, 3 years · own retention");
  return { calls, router };
}

describe("Pool › Snapshots", () => {
  beforeEach(installEventSource);

  it("lists the whole pool's snapshots with their kind, datasets, sizes and status, and the pool's retention", async () => {
    api();
    renderApp("/pools/p1/snapshots");

    const table = await screen.findByRole("table", { name: "Snapshots" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(all.length + 1);
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent.replace(USED_HINT, "")),
    ).toEqual(["", "Snapshot", "Kind", "Datasets", "Created", "Used", "Referenced", "Status", "Actions"]);

    const manualRow = rowOf(manual.name);
    expect(manualRow.getByText("Before upgrade")).toBeTruthy();
    expect(manualRow.getByText("Manual")).toBeTruthy();
    expect(manualRow.getByText(formatTime(manual.createdAt))).toBeTruthy();
    expect(manualRow.getByText("1.2 GB")).toBeTruthy();
    expect(manualRow.getByText("800 GB")).toBeTruthy();

    expect(rowOf(auto.name).getByText("Automatic")).toBeTruthy();
    expect(rowOf(other.name).getByText("Other")).toBeTruthy();
    expect(rowOf(held.name).getByText("Protected")).toBeTruthy();
    expect(rowOf(partly.name).getByText("Partly protected")).toBeTruthy();
    expect(rowOf(viewed.name).getByText("Being viewed")).toBeTruthy();
    expect(rowOf(foreignHold.name).getByText("Another tag, can't release")).toBeTruthy();

    expect(screen.getByRole("heading", { name: "Snapshots" })).toBeTruthy();
    expect(screen.getByText("Pool retention: 7 days, 4 weeks, 6 months · 1 dataset has its own")).toBeTruthy();
    for (const name of ["Take snapshot", "Remove selected", "Protect selected", "Edit retention"]) expect(button(name)).toBeTruthy();
    expect(button(`Protect ${auto.name}`)).toBeTruthy();
    expect(button(`Protect ${other.name}`)).toBeTruthy();
    expect(button(`Unprotect ${held.name}`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: `Protect ${held.name}` })).toBeNull();
  });

  it("counts the datasets holding each name, with a Tooltip listing them", async () => {
    api();
    renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    const count = rowOf(other.name).getByRole("button", { name: `${other.name} is held by 2 datasets` });
    expect(count.textContent).toBe("2");
    const tooltip = document.getElementById(count.getAttribute("aria-describedby") ?? "");
    expect(tooltip?.textContent).toBe("Held by 2 datasetstank/backupstank/pve");
    expect(rowOf(manual.name).getByRole("button", { name: `${manual.name} is held by 1 dataset` }).textContent).toBe("1");
  });

  it("offers Browse on every snapshot, Other ones too, opening Pool › Files in the whole pool", async () => {
    api();
    const router = renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    for (const snapshot of all)
      expect(
        rowOf(snapshot.name)
          .getByRole("link", { name: `Browse ${snapshot.name}` })
          .getAttribute("href"),
      ).toBe(`/pools/p1/files?${new URLSearchParams({ snapshot: snapshot.name }).toString()}`);
    fireEvent.click(rowOf(auto.name).getByRole("link", { name: `Browse ${auto.name}` }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pools/p1/files"));
    expect(router.state.location.search).toBe(`?snapshot=${auto.name}`);
  });

  it("lets any snapshot that isn't held or viewed be selected, Other ones too", async () => {
    api();
    renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    for (const snapshot of [auto, manual, other]) expect(checkbox(snapshot.name).disabled).toBe(false);
    for (const snapshot of [held, partly, viewed, foreignHold, heldOther]) expect(checkbox(snapshot.name).disabled).toBe(true);
    expect(button("Remove selected").disabled).toBe(true);
    expect(button("Protect selected").disabled).toBe(true);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select all snapshots" }));
    for (const snapshot of [auto, manual, other]) expect(checkbox(snapshot.name).checked).toBe(true);
    expect(button("Remove selected").disabled).toBe(false);

    fireEvent.click(checkbox(manual.name));
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Select all snapshots" }).indeterminate).toBe(true);
  });

  it("disables Take, Remove, Protect and Unprotect while the pool is open read-only, keeping Browse and Edit retention", async () => {
    api({}, makePoolDetail({ state: "imported", readOnly: { otherDiskFound: false } }));
    renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    fireEvent.click(screen.getByRole("checkbox", { name: "Select all snapshots" }));
    for (const name of ["Take snapshot", "Remove selected", "Protect selected", `Protect ${auto.name}`, `Unprotect ${held.name}`])
      expect(button(name).disabled).toBe(true);
    expect(screen.getAllByRole("tooltip", { hidden: true }).map((tip) => tip.textContent)).toContain("The pool is open read-only");
    expect(rowOf(auto.name).getByRole("link", { name: `Browse ${auto.name}` })).toBeTruthy();
    expect(button("Edit retention").disabled).toBe(false);
  });

  it("offers the whole pool and every dataset by its path in the Scope picker", async () => {
    api();
    renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });
    await waitFor(() => {
      fireEvent.click(scopePicker());
      expect(screen.getAllByRole("option")).toHaveLength(datasets.length + 1);
    });

    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Whole poolEvery dataset, snapshots grouped by name",
      "tank3 snapshots · Pool retention",
      "backups41 snapshots · Own retention · Home backups",
      "backups/photos38 snapshots · Retention from backups",
      "pve14 snapshots · Pool retention",
      "pve/vm-101-disk-0Volume · 14 snapshots · Pool retention",
    ]);
  });

  it("switches to a dataset's own snapshots, keeping the scope in the address", async () => {
    const calls = api();
    const router = renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });
    await waitFor(() => expect(calls.some((call) => call.url === "/api/pools/p1/datasets")).toBe(true));
    await screen.findByText("tank", { selector: "[role=option] span span" });

    choose(scopePicker(), "backups");
    await waitFor(() => expect(router.state.location.search).toBe("?dataset=tank%2Fbackups"));
    expect(await screen.findByRole("heading", { name: "Snapshots of backups" })).toBeTruthy();
    await screen.findByText(backupsOther.name);
    expect(calls.some((call) => call.method === "GET" && call.url === BACKUPS)).toBe(true);
    expect(screen.getByText("Keeps 7 days, 4 weeks, 12 months, 3 years · own retention")).toBeTruthy();
    expect(screen.getByText("Target of Home backups")).toBeTruthy();
    expect(
      within(screen.getByRole("table", { name: "Snapshots" }))
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent.replace(USED_HINT, "")),
    ).not.toContain("Datasets");
    expect(
      rowOf(backupsOther.name)
        .getByRole("link", { name: `Browse ${backupsOther.name}` })
        .getAttribute("href"),
    ).toBe(`/pools/p1/files?${new URLSearchParams({ dataset: "tank/backups", snapshot: backupsOther.name }).toString()}`);

    choose(scopePicker(), "Whole pool");
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(await screen.findByRole("heading", { name: "Snapshots" })).toBeTruthy();
  });

  it("has no Browse in a volume's scope", async () => {
    api({
      "GET /api/pools/p1/snapshots?dataset=tank%2Fpve%2Fvm-101-disk-0": listOf(
        "tank/pve/vm-101-disk-0",
        makeSnapshot({ datasets: ["tank/pve/vm-101-disk-0"] }),
      ),
    });
    renderApp("/pools/p1/snapshots?dataset=tank%2Fpve%2Fvm-101-disk-0");
    await screen.findByRole("table", { name: "Snapshots" });
    await screen.findByText("Keeps 7 days, 4 weeks, 6 months · pool retention");

    expect(screen.queryByRole("link", { name: /^Browse/ })).toBeNull();
    expect(button(`Protect ${auto.name}`)).toBeTruthy();
  });

  it("offers the whole pool when the dataset is no longer on the pool", async () => {
    api({
      "GET /api/pools/p1/snapshots?dataset=tank%2Fgone": () =>
        Response.json({ code: "dataset-not-found", message: "The pool has no dataset tank/gone." }, { status: 404 }),
    });
    const router = renderApp("/pools/p1/snapshots?dataset=tank%2Fgone");

    expect(await screen.findByText("This dataset is no longer on the pool")).toBeTruthy();
    fireEvent.click(button("Show the whole pool"));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(await screen.findByRole("table", { name: "Snapshots" })).toBeTruthy();
  });

  it("says the pool isn't imported and offers Wake pool, without asking for the list; the pool's retention still saves", async () => {
    const calls = api(
      {
        "POST /api/pools/p1/wake": () => new Response(null, { status: 202 }),
        "PUT /api/pools/p1/retention": retention({ days: 14 }, [{ path: "backups", policy: backupsOwn }]),
      },
      makePoolDetail(),
    );
    renderApp("/pools/p1/snapshots");

    expect(await screen.findByText("Wake the pool to list its snapshots")).toBeTruthy();
    expect(screen.getByText("tank isn't imported, so its snapshots can't be read.")).toBeTruthy();
    expect(await screen.findByText("Pool retention: 7 days, 4 weeks, 6 months · 1 dataset has its own")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Take snapshot" })).toBeNull();
    expect(scopePicker().hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Wake the pool to choose a dataset")).toBeTruthy();
    expect(calls.some((call) => call.url.startsWith("/api/pools/p1/snapshots") || call.url === "/api/pools/p1/datasets")).toBe(false);

    // The header's Wake pool, then the card's.
    const [, wake] = screen.getAllByRole("button", { name: "Wake pool" });
    if (wake === undefined) throw new Error("No Wake pool in the card.");
    fireEvent.click(wake);
    await waitFor(() => expect(posts(calls, "/api/pools/p1/wake")).toHaveLength(1));

    fireEvent.click(button("Edit retention"));
    const dialog = within(await screen.findByRole("dialog", { name: "Edit retention" }));
    fireEvent.change(dialog.getByLabelText(/^Days/), { target: { value: "14" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts(calls, "/api/pools/p1/retention")).toEqual([{ days: 14, weeks: 4, months: 6, years: 0 }]));
    expect(await screen.findByText("Pool retention: 14 days, 4 weeks, 6 months · 1 dataset has its own")).toBeTruthy();
    expect(calls.some((call) => call.url.startsWith("/api/pools/p1/snapshots"))).toBe(false);
  });

  it("says a dataset's retention needs the pool imported, rather than loading for ever", async () => {
    api({}, makePoolDetail());
    renderApp("/pools/p1/snapshots?dataset=tank%2Fbackups");

    expect(await screen.findByText("Wake the pool to list its snapshots")).toBeTruthy();
    expect(await screen.findByText("Wake the pool to see this dataset's retention")).toBeTruthy();
  });

  it("says when a dataset's retention couldn't be loaded", async () => {
    api({ "GET /api/pools/p1/datasets": () => Response.json({ code: "zfs-failed", message: "zfs list failed." }, { status: 502 }) });
    renderApp("/pools/p1/snapshots?dataset=tank%2Fbackups");

    expect(await screen.findByText("Retention couldn't be loaded")).toBeTruthy();
  });

  it("shows the not-imported card when the list answers that the pool isn't imported", async () => {
    api({ "GET /api/pools/p1/snapshots": () => Response.json({ code: "asleep", message: "The pool isn't imported." }, { status: 409 }) });
    renderApp("/pools/p1/snapshots");

    expect(await screen.findByText("Wake the pool to list its snapshots")).toBeTruthy();
    expect(screen.queryByText("Couldn't load the snapshots")).toBeNull();
  });

  it("says when there are no snapshots, and offers Take snapshot", async () => {
    api({ "GET /api/pools/p1/snapshots": listOf(null), [`GET ${BACKUPS}`]: listOf("tank/backups") });
    renderApp("/pools/p1/snapshots");

    expect(await screen.findByText("No snapshots yet")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Take snapshot" })).toHaveLength(2);
  });

  it("names the dataset when it has no snapshots", async () => {
    api({ [`GET ${BACKUPS}`]: listOf("tank/backups") });
    renderApp("/pools/p1/snapshots?dataset=tank%2Fbackups");

    expect(await screen.findByText("No snapshots of backups yet")).toBeTruthy();
  });

  it("shows loading", async () => {
    api({ "GET /api/pools/p1/snapshots": () => new Promise<Response>(() => undefined) });
    renderApp("/pools/p1/snapshots");

    expect(await screen.findByText("Loading snapshots…")).toBeTruthy();
  });

  it("shows an error with Try again", async () => {
    let answers = 0;
    api({
      "GET /api/pools/p1/snapshots": () =>
        ++answers === 1
          ? Response.json({ code: "helper-unavailable", message: "The helper is not running." }, { status: 503 })
          : listOf(null, auto)(),
    });
    renderApp("/pools/p1/snapshots");

    expect(await screen.findByText("Couldn't load the snapshots")).toBeTruthy();
    expect(screen.getByText("The helper is not running.")).toBeTruthy();
    fireEvent.click(button("Try again"));
    expect(await screen.findByRole("table", { name: "Snapshots" })).toBeTruthy();
  });
});

describe("Pool › Snapshots: a second Pool on the same Disk", () => {
  beforeEach(installEventSource);

  const [first, second] = makeTwoPools({ state: "imported" });
  const media = makePoolDetail(second);
  const films = makeSnapshot({ name: "notlost-auto-20261207T110000Z", datasets: ["media", "media/films"] });

  it("lists its own snapshots and saves its own retention, asking nothing of the first Pool", async () => {
    const calls = mockApi({
      "GET /api/session": signedIn,
      "GET /api/notices/summary": noUnseen,
      "GET /api/pools/p1": () => Response.json(makePoolDetail(first)),
      "GET /api/pools/p2": () => Response.json(media),
      "GET /api/pools/p2/snapshots": listOf(null, films),
      "GET /api/pools/p2/datasets": () => Response.json({ datasets: [makeDataset("media"), makeDataset("media/films")] }),
      "GET /api/pools/p2/retention": retention({ days: 3 }),
      "PUT /api/pools/p2/retention": retention({ days: 10 }),
    });
    renderApp("/pools/p2/snapshots");

    await screen.findByRole("table", { name: "Snapshots" });
    expect(rowOf(films.name).getByText("Automatic")).toBeTruthy();
    expect(
      rowOf(films.name)
        .getByRole("link", { name: `Browse ${films.name}` })
        .getAttribute("href"),
    ).toBe(`/pools/p2/files?${new URLSearchParams({ snapshot: films.name }).toString()}`);
    expect(await screen.findByText("Pool retention: 3 days, 4 weeks, 6 months")).toBeTruthy();

    fireEvent.click(button("Edit retention"));
    const dialog = within(await screen.findByRole("dialog", { name: "Edit retention" }));
    fireEvent.change(dialog.getByLabelText(/^Days/), { target: { value: "10" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts(calls, "/api/pools/p2/retention")).toEqual([{ days: 10, weeks: 4, months: 6, years: 0 }]));
    expect(await screen.findByText("Pool retention: 10 days, 4 weeks, 6 months")).toBeTruthy();

    const snapshotCalls = calls.filter((call) => /^\/api\/pools\/[^/]+\/(snapshots|datasets|retention)/.test(call.url));
    expect(snapshotCalls.length).toBeGreaterThan(0);
    expect(snapshotCalls.every((call) => call.url.startsWith("/api/pools/p2/"))).toBe(true);
    expect(calls.some((call) => call.url.startsWith("/api/pools/p1"))).toBe(false);
  });
});

describe("Pool › Snapshots: Remove snapshots", () => {
  beforeEach(installEventSource);

  const preview = makeRemovalPreview({
    removable: [
      { dataset: "tank", name: auto.name, reclaimBytes: 1_000_000_000 },
      { dataset: "tank/backups", name: auto.name, reclaimBytes: 500_000_000 },
    ],
    refused: [{ dataset: "tank", name: manual.name, reason: "zfs-refused", message: "snapshot has dependent clones" }],
    totalReclaimBytes: 2_500_000_000,
  });

  async function openRemove(extra: Answers) {
    const calls = api({ "POST /api/pools/p1/snapshots/removal-preview": () => Response.json(preview), ...extra });
    renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });
    fireEvent.click(checkbox(auto.name));
    fireEvent.click(checkbox(manual.name));
    fireEvent.click(button("Remove selected"));
    const dialog = await screen.findByRole("dialog", { name: "Remove 2 snapshots from 2 datasets?" });
    await within(dialog).findByText("Removes 2 snapshots");
    return { calls, dialog: within(dialog) };
  }

  it("lists the dry run per dataset: what goes, what is refused and why, the space freed, and that it is audited", async () => {
    const { calls, dialog } = await openRemove({});

    expect(posts(calls, "/api/pools/p1/snapshots/removal-preview").at(-1)).toEqual({ names: [auto.name, manual.name] });
    const removes = within(dialog.getByRole("region", { name: "Snapshots to remove" }));
    expect(removes.getByText(`tank@${auto.name}`)).toBeTruthy();
    expect(removes.getByText(`tank/backups@${auto.name}`)).toBeTruthy();
    expect(dialog.getByText("Space freed: 2.5 GB")).toBeTruthy();
    const refused = within(dialog.getByRole("region", { name: "Snapshots that can't be removed" }));
    expect(refused.getByText(`tank@${manual.name}`)).toBeTruthy();
    expect(refused.getByText("ZFS refused: snapshot has dependent clones")).toBeTruthy();
    expect(dialog.getByText(/This action is recorded in the audit log\./)).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Remove snapshots" }).className).toContain("bg-danger");
    expect(posts(calls, "/api/pools/p1/snapshots/remove")).toHaveLength(0);
  });

  it.each([
    ["protected", "It is protected. Unprotect it first."],
    ["being-viewed", "It is open in Files. Close it there first."],
    ["not-found", "It no longer exists."],
  ] as const)("says in plain words why a %s snapshot is refused", async (reason, text) => {
    api({
      "POST /api/pools/p1/snapshots/removal-preview": () =>
        Response.json(makeRemovalPreview({ refused: [{ dataset: "tank", name: auto.name, reason, message: "refused" }] })),
    });
    renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });
    fireEvent.click(checkbox(auto.name));
    fireEvent.click(button("Remove selected"));

    const dialog = within(await screen.findByRole("dialog", { name: /^Remove 1 snapshot from/ }));
    expect(await dialog.findByText(text)).toBeTruthy();
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Remove snapshots" }).disabled).toBe(true);
  });

  it("removes the names on every dataset in the whole pool, and closes when all went", async () => {
    const { calls, dialog } = await openRemove({
      "POST /api/pools/p1/snapshots/remove": results(
        { dataset: "tank", name: auto.name, ok: true, message: null },
        { dataset: "tank/backups", name: auto.name, ok: true, message: null },
      ),
    });

    fireEvent.click(dialog.getByRole("button", { name: "Remove snapshots" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/pools/p1/snapshots/remove")).toEqual([{ names: [auto.name] }]);
    expect(checkbox(manual.name).checked).toBe(true);
    expect(checkbox(auto.name).checked).toBe(false);
  });

  it("removes from the scope's dataset only", async () => {
    const { calls } = await openBackups({
      "POST /api/pools/p1/snapshots/removal-preview": () =>
        Response.json(makeRemovalPreview({ removable: [{ dataset: "tank/backups", name: backupsAuto.name, reclaimBytes: 1 }] })),
      "POST /api/pools/p1/snapshots/remove": results({ dataset: "tank/backups", name: backupsAuto.name, ok: true, message: null }),
    });
    fireEvent.click(checkbox(backupsAuto.name));
    fireEvent.click(button("Remove selected"));

    const dialog = within(await screen.findByRole("dialog", { name: "Remove 1 snapshot from backups?" }));
    fireEvent.click(await dialog.findByRole("button", { name: "Remove snapshots" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/pools/p1/snapshots/removal-preview")).toEqual([{ dataset: "tank/backups", names: [backupsAuto.name] }]);
    expect(posts(calls, "/api/pools/p1/snapshots/remove")).toEqual([{ dataset: "tank/backups", names: [backupsAuto.name] }]);
  });

  it("names the Other snapshots, and removes them only once the tick is set, confirming them", async () => {
    const { calls } = await openBackups({
      "POST /api/pools/p1/snapshots/removal-preview": () =>
        Response.json(
          makeRemovalPreview({
            removable: [
              { dataset: "tank/backups", name: backupsAuto.name, reclaimBytes: 1 },
              { dataset: "tank/backups", name: backupsOther.name, reclaimBytes: 1 },
            ],
            others: [backupsOther.name],
          }),
        ),
      "POST /api/pools/p1/snapshots/remove": results(
        { dataset: "tank/backups", name: backupsAuto.name, ok: true, message: null },
        { dataset: "tank/backups", name: backupsOther.name, ok: true, message: null },
      ),
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all snapshots" }));
    fireEvent.click(button("Remove selected"));

    const dialog = within(await screen.findByRole("dialog", { name: "Remove 2 snapshots from backups?" }));
    expect(await dialog.findByText("1 of them was not made by NotLost")).toBeTruthy();
    const remove = dialog.getByRole<HTMLButtonElement>("button", { name: "Remove snapshots" });
    expect(remove.disabled).toBe(true);

    fireEvent.click(dialog.getByRole("checkbox", { name: "Remove snapshots NotLost didn't make" }));
    expect(remove.disabled).toBe(false);
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/pools/p1/snapshots/remove")).toEqual([
      { dataset: "tank/backups", names: [backupsAuto.name, backupsOther.name], confirmOther: true },
    ]);
  });

  it("shows each failure with ZFS's message, and tries the failed ones again", async () => {
    const { calls, dialog } = await openRemove({
      "POST /api/pools/p1/snapshots/remove": results(
        { dataset: "tank", name: auto.name, ok: true, message: null },
        { dataset: "tank/backups", name: auto.name, ok: false, message: "dataset is busy" },
      ),
    });

    fireEvent.click(dialog.getByRole("button", { name: "Remove snapshots" }));
    const failed = within(await screen.findByRole("dialog", { name: "Remove snapshots" }));
    expect(failed.getByText("Couldn't remove 1 snapshot")).toBeTruthy();
    expect(failed.getByText(`tank/backups@${auto.name}`)).toBeTruthy();
    expect(failed.getByText("dataset is busy")).toBeTruthy();

    fireEvent.click(failed.getByRole("button", { name: "Try again" }));
    await screen.findByRole("dialog", { name: /^Remove 1 snapshot from/ });
    await waitFor(() => expect(posts(calls, "/api/pools/p1/snapshots/removal-preview").at(-1)).toEqual({ names: [auto.name] }));
  });

  it("shows a failed request in an alert", async () => {
    const { dialog } = await openRemove({
      "POST /api/pools/p1/snapshots/remove": () => Response.json({ code: "disk-busy", message: "The disk is busy." }, { status: 409 }),
    });

    fireEvent.click(dialog.getByRole("button", { name: "Remove snapshots" }));
    expect(await dialog.findByText("The disk is busy.")).toBeTruthy();
    expect(dialog.getByText("Couldn't remove the snapshots")).toBeTruthy();
  });
});

describe("Pool › Snapshots: Protect and Unprotect", () => {
  beforeEach(installEventSource);

  it("protects a NotLost snapshot at once, on every dataset of the whole pool", async () => {
    const calls = api({ "POST /api/pools/p1/snapshots/protect": results({ name: auto.name, ok: true, message: null }) });
    renderApp("/pools/p1/snapshots");

    fireEvent.click(await screen.findByRole("button", { name: `Protect ${auto.name}` }));
    await waitFor(() => expect(posts(calls, "/api/pools/p1/snapshots/protect")).toEqual([{ names: [auto.name] }]));
  });

  it("protects in the scope's dataset only", async () => {
    const { calls } = await openBackups({
      "POST /api/pools/p1/snapshots/protect": results({ dataset: "tank/backups", name: backupsAuto.name, ok: true, message: null }),
    });

    fireEvent.click(button(`Protect ${backupsAuto.name}`));
    await waitFor(() =>
      expect(posts(calls, "/api/pools/p1/snapshots/protect")).toEqual([{ dataset: "tank/backups", names: [backupsAuto.name] }]),
    );
  });

  it("asks before protecting an Other snapshot, naming it, then confirms it", async () => {
    const { calls } = await openBackups({
      "POST /api/pools/p1/snapshots/protect": results({ dataset: "tank/backups", name: backupsOther.name, ok: true, message: null }),
    });

    fireEvent.click(button(`Protect ${backupsOther.name}`));
    const dialog = within(await screen.findByRole("dialog", { name: `Protect ${backupsOther.name}?` }));
    expect(dialog.getByText(/NotLost didn't make this snapshot of backups\./)).toBeTruthy();
    expect(dialog.getByText(/neither NotLost nor the tool that made it, such as sanoid, can remove it/)).toBeTruthy();
    expect(dialog.getByText(`tank/backups@${backupsOther.name}`)).toBeTruthy();
    expect(posts(calls, "/api/pools/p1/snapshots/protect")).toHaveLength(0);

    fireEvent.click(dialog.getByRole("button", { name: "Protect snapshot" }));
    await waitFor(() =>
      expect(posts(calls, "/api/pools/p1/snapshots/protect")).toEqual([
        { dataset: "tank/backups", names: [backupsOther.name], confirmOther: true },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("protects the selected snapshots, asking first when Other ones are among them", async () => {
    const calls = api({
      "POST /api/pools/p1/snapshots/protect": results(
        { name: auto.name, ok: true, message: null },
        { name: manual.name, ok: true, message: null },
        { name: other.name, ok: true, message: null },
      ),
    });
    renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    fireEvent.click(screen.getByRole("checkbox", { name: "Select all snapshots" }));
    fireEvent.click(button("Protect selected"));
    const dialog = within(await screen.findByRole("dialog", { name: "Protect 3 snapshots?" }));
    expect(dialog.getByText(`tank/backups@${other.name}`)).toBeTruthy();
    expect(dialog.getByText(`tank/pve@${other.name}`)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Protect snapshots" }));
    await waitFor(() =>
      expect(posts(calls, "/api/pools/p1/snapshots/protect")).toEqual([
        { names: [auto.name, manual.name, other.name], confirmOther: true },
      ]),
    );
  });

  it("shows ZFS's message when protecting fails, with Try again", async () => {
    const calls = api({ "POST /api/pools/p1/snapshots/protect": results({ name: auto.name, ok: false, message: "tag already exists" }) });
    renderApp("/pools/p1/snapshots");

    fireEvent.click(await screen.findByRole("button", { name: `Protect ${auto.name}` }));
    const alert = within(await screen.findByRole("alert"));
    expect(alert.getByText("Couldn't protect 1 snapshot")).toBeTruthy();
    expect(alert.getByText(/tag already exists/)).toBeTruthy();

    fireEvent.click(alert.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(posts(calls, "/api/pools/p1/snapshots/protect")).toHaveLength(2));
  });

  it("drops a dataset scope's failure and selection when Back leaves the scope, so nothing acts on the whole pool", async () => {
    const calls = api({
      "POST /api/pools/p1/snapshots/protect": results({
        dataset: "tank/backups",
        name: backupsAuto.name,
        ok: false,
        message: "tag already exists",
      }),
    });
    const router = renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });
    await screen.findByText("tank", { selector: "[role=option] span span" });
    choose(scopePicker(), "backups");
    await screen.findByText(backupsOther.name);

    fireEvent.click(checkbox(backupsAuto.name));
    fireEvent.click(button(`Protect ${backupsAuto.name}`));
    expect(await screen.findByText("Couldn't protect 1 snapshot")).toBeTruthy();

    await router.navigate(-1);
    expect(await screen.findByRole("heading", { name: "Snapshots" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(checkbox(auto.name).checked).toBe(false);
    expect(posts(calls, "/api/pools/p1/snapshots/protect")).toEqual([{ dataset: "tank/backups", names: [backupsAuto.name] }]);
  });

  it("asks before unprotecting, then unprotects", async () => {
    const calls = api({ "POST /api/pools/p1/snapshots/unprotect": results({ name: held.name, ok: true, message: null }) });
    renderApp("/pools/p1/snapshots");

    fireEvent.click(await screen.findByRole("button", { name: `Unprotect ${held.name}` }));
    const dialog = within(await screen.findByRole("dialog", { name: `Unprotect ${held.name}?` }));
    expect(posts(calls, "/api/pools/p1/snapshots/unprotect")).toHaveLength(0);
    fireEvent.click(dialog.getByRole("button", { name: "Unprotect" }));
    await waitFor(() => expect(posts(calls, "/api/pools/p1/snapshots/unprotect")).toEqual([{ names: [held.name] }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("says the tool that made an Other snapshot may remove it once unprotected, and confirms it", async () => {
    const calls = api({ "POST /api/pools/p1/snapshots/unprotect": results({ name: heldOther.name, ok: true, message: null }) });
    renderApp("/pools/p1/snapshots");

    fireEvent.click(await screen.findByRole("button", { name: `Unprotect ${heldOther.name}` }));
    const dialog = within(await screen.findByRole("dialog", { name: `Unprotect ${heldOther.name}?` }));
    expect(dialog.getByText(/the tool that made it, such as sanoid, may remove it/)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Unprotect" }));
    await waitFor(() =>
      expect(posts(calls, "/api/pools/p1/snapshots/unprotect")).toEqual([{ names: [heldOther.name], confirmOther: true }]),
    );
  });

  it("cancels an unprotect without sending it", async () => {
    const calls = api();
    renderApp("/pools/p1/snapshots");

    fireEvent.click(await screen.findByRole("button", { name: `Unprotect ${held.name}` }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/pools/p1/snapshots/unprotect")).toHaveLength(0);
  });
});

describe("Pool › Snapshots: Take snapshot", () => {
  beforeEach(installEventSource);

  const created = makeSnapshot({ name: "notlost-manual-20261207T120000Z", kind: "manual", label: "Before move" });

  it("asks for a dataset in the whole pool, then takes it with the trimmed label", async () => {
    const calls = api({ "POST /api/pools/p1/snapshots": () => Response.json(created, { status: 201 }) });
    renderApp("/pools/p1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    fireEvent.click(button("Take snapshot"));
    const dialog = within(await screen.findByRole("dialog", { name: "Take snapshot" }));
    expect(await dialog.findByText("The pool itself, tank, covers all 5 datasets.")).toBeTruthy();
    const label = dialog.getByLabelText<HTMLInputElement>(/Label/);
    expect(label.maxLength).toBe(200);
    fireEvent.change(label, { target: { value: "  Before move  " } });
    fireEvent.click(dialog.getByRole("button", { name: "Take snapshot" }));
    expect(await dialog.findByText("Choose a dataset.")).toBeTruthy();
    expect(posts(calls, "/api/pools/p1/snapshots")).toHaveLength(0);

    choose(dialog.getByRole("combobox", { name: /Dataset/ }), "backups");
    expect(dialog.getByText("Also covers 1 dataset below it: backups/photos.")).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Take snapshot" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/pools/p1/snapshots")).toEqual([{ dataset: "tank/backups", label: "Before move" }]);
  });

  it("fills in the scope's dataset, and sends no label when it is left empty", async () => {
    const { calls } = await openBackups({ "POST /api/pools/p1/snapshots": () => Response.json(created, { status: 201 }) });

    fireEvent.click(button("Take snapshot"));
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("combobox", { name: /Dataset/ }).textContent).toBe("backups");
    fireEvent.click(dialog.getByRole("button", { name: "Take snapshot" }));
    await waitFor(() => expect(posts(calls, "/api/pools/p1/snapshots")).toEqual([{ dataset: "tank/backups" }]));
  });

  it("shows ZFS's message when it fails, and tries again", async () => {
    const { calls } = await openBackups({
      "POST /api/pools/p1/snapshots": () => Response.json({ code: "zfs-failed", message: "out of space" }, { status: 502 }),
    });

    fireEvent.click(button("Take snapshot"));
    const dialog = within(await screen.findByRole("dialog", { name: "Take snapshot" }));
    fireEvent.click(dialog.getByRole("button", { name: "Take snapshot" }));
    expect(await dialog.findByText("out of space")).toBeTruthy();
    expect(dialog.getByText("Couldn't take the snapshot")).toBeTruthy();

    fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(posts(calls, "/api/pools/p1/snapshots")).toHaveLength(2));
  });
});

async function openRetention(extra: Answers = {}, pool: PoolDetail = importedPool) {
  const calls = api(extra, pool);
  renderApp("/pools/p1/snapshots");
  await screen.findByText("Pool retention: 7 days, 4 weeks, 6 months · 1 dataset has its own");
  fireEvent.click(button("Edit retention"));
  const dialog = within(await screen.findByRole("dialog", { name: "Edit retention" }));
  return { calls, dialog };
}
const field = (dialog: Pick<typeof screen, "getByLabelText">, name: string) =>
  dialog.getByLabelText<HTMLInputElement>(new RegExp(`^${name}`));
const settingsWith = (disk: { days: number; weeks: number; months: number; years: number }) =>
  retention(disk, [{ path: "backups", policy: backupsOwn }]);

describe("Pool › Snapshots: Edit retention", () => {
  beforeEach(installEventSource);

  it("saves a raised pool policy, years too, with a plain Save and no preview", async () => {
    const { calls, dialog } = await openRetention({
      "PUT /api/pools/p1/retention": settingsWith({ days: 14, weeks: 4, months: 6, years: 2 }),
    });
    expect(field(dialog, "Days").value).toBe("7");
    expect(field(dialog, "Weeks").value).toBe("4");
    expect(field(dialog, "Months").value).toBe("6");
    expect(field(dialog, "Years").value).toBe("0");

    fireEvent.change(field(dialog, "Days"), { target: { value: "14" } });
    fireEvent.change(field(dialog, "Years"), { target: { value: "2" } });
    const save = dialog.getByRole("button", { name: "Save" });
    expect(save.className).not.toContain("bg-danger");
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/pools/p1/retention")).toEqual([{ days: 14, weeks: 4, months: 6, years: 2 }]);
    expect(posts(calls, "/api/pools/p1/retention/preview")).toHaveLength(0);
    expect(await screen.findByText("Pool retention: 14 days, 4 weeks, 6 months, 2 years · 1 dataset has its own")).toBeTruthy();
  });

  it("lists each dataset@name the next prune would remove when a count is lowered, and confirms the lowering", async () => {
    const { calls, dialog } = await openRetention({
      "POST /api/pools/p1/retention/preview": () =>
        Response.json({
          available: true,
          wouldRemove: [{ dataset: "tank", name: auto.name, label: null, createdAt: auto.createdAt, usedBytes: 1_200_000_000 }],
          reclaimBytes: 3_000_000_000,
        }),
      "PUT /api/pools/p1/retention": settingsWith({ days: 7, weeks: 1, months: 6, years: 0 }),
    });

    fireEvent.change(field(dialog, "Weeks"), { target: { value: "1" } });
    expect(await dialog.findByText("The next prune removes 1 snapshot")).toBeTruthy();
    const list = within(dialog.getByRole("list", { name: "Snapshots the next prune removes" }));
    expect(list.getByText(`tank@${auto.name}`)).toBeTruthy();
    expect(dialog.getByText("Space freed: 3.0 GB")).toBeTruthy();
    expect(dialog.getByText("Was 4")).toBeTruthy();
    expect(posts(calls, "/api/pools/p1/retention/preview").at(-1)).toEqual({ policy: { days: 7, weeks: 1, months: 6, years: 0 } });

    const save = dialog.getByRole("button", { name: "Save and remove 1" });
    expect(save.className).toContain("bg-danger");
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/pools/p1/retention")).toEqual([{ days: 7, weeks: 1, months: 6, years: 0, confirmLowering: true }]);
  });

  it("never shows the previous counts' list or count while the new preview is checked", async () => {
    const second = Promise.withResolvers<Response>();
    let previews = 0;
    const { dialog } = await openRetention({
      "POST /api/pools/p1/retention/preview": () => {
        previews++;
        if (previews > 1) return second.promise;
        return Response.json({
          available: true,
          wouldRemove: [{ dataset: "tank", name: auto.name, label: null, createdAt: auto.createdAt, usedBytes: 1_000 }],
          reclaimBytes: 1_000,
        });
      },
    });

    fireEvent.change(field(dialog, "Weeks"), { target: { value: "1" } });
    expect(await dialog.findByRole("button", { name: "Save and remove 1" })).toBeTruthy();

    fireEvent.change(field(dialog, "Days"), { target: { value: "1" } });
    expect(await dialog.findByText("Checking what the next prune would remove…")).toBeTruthy();
    expect(dialog.queryByText("The next prune removes 1 snapshot")).toBeNull();
    expect(dialog.getByRole("button", { name: "Save" })).toBeTruthy();

    second.resolve(Response.json({ available: true, wouldRemove: [], reclaimBytes: 0 }));
    expect(await dialog.findByText("Nothing to remove")).toBeTruthy();
  });

  it("says the list can't be shown while the pool isn't imported, and still saves", async () => {
    const { calls, dialog } = await openRetention(
      {
        "POST /api/pools/p1/retention/preview": () => Response.json({ available: false }),
        "PUT /api/pools/p1/retention": settingsWith({ days: 3, weeks: 4, months: 6, years: 0 }),
      },
      makePoolDetail(),
    );

    fireEvent.change(field(dialog, "Days"), { target: { value: "3" } });
    expect(await dialog.findByText(/can't be listed until the pool is imported/)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(posts(calls, "/api/pools/p1/retention")).toEqual([{ days: 3, weeks: 4, months: 6, years: 0, confirmLowering: true }]),
    );
  });

  it("asks for at least one count of 1 or more, and for whole numbers up to 999", async () => {
    const { calls, dialog } = await openRetention();

    for (const name of ["Days", "Weeks", "Months", "Years"]) fireEvent.change(field(dialog, name), { target: { value: "0" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByText("At least one count must be 1 or more.")).toBeTruthy();

    fireEvent.change(field(dialog, "Years"), { target: { value: "1000" } });
    expect(dialog.getByText("Enter a whole number from 0 to 999.")).toBeTruthy();
    expect(posts(calls, "/api/pools/p1/retention")).toHaveLength(0);
  });

  it("shows a failed save", async () => {
    const { dialog } = await openRetention({
      "PUT /api/pools/p1/retention": () => Response.json({ code: "internal", message: "The database is busy." }, { status: 500 }),
    });

    fireEvent.change(field(dialog, "Days"), { target: { value: "8" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByText("The database is busy.")).toBeTruthy();
  });
});

async function openDatasetRetention(extra: Answers = {}) {
  const opened = await openBackups(extra);
  fireEvent.click(button("Edit retention"));
  const dialog = within(await screen.findByRole("dialog", { name: "Edit retention of backups" }));
  return { ...opened, dialog };
}

describe("Pool › Snapshots: Edit retention of a dataset", () => {
  beforeEach(installEventSource);

  it("edits the dataset's own policy, saying who else uses it", async () => {
    const { calls, dialog } = await openDatasetRetention({
      "PUT /api/pools/p1/retention/dataset": retention({}, [{ path: "backups", policy: { ...backupsOwn, years: 5 } }]),
    });
    const radios = within(dialog.getByRole("radiogroup", { name: "Retention of backups" }));
    expect(radios.getByRole<HTMLInputElement>("radio", { name: "Its own" }).checked).toBe(true);
    expect(dialog.getByText("Pool retention: 7 days, 4 weeks, 6 months, 0 years")).toBeTruthy();
    expect(dialog.getByText("Also used by backups/photos, which has none of its own.")).toBeTruthy();
    expect(field(dialog, "Months").value).toBe("12");
    expect(field(dialog, "Years").value).toBe("3");

    fireEvent.change(field(dialog, "Years"), { target: { value: "5" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/pools/p1/retention/dataset")).toEqual([
      { dataset: "tank/backups", policy: { days: 7, weeks: 4, months: 12, years: 5 } },
    ]);
  });

  it("goes back to the parent's policy, listing what the lower counts would remove, and sends policy null", async () => {
    const { calls, dialog } = await openDatasetRetention({
      "POST /api/pools/p1/retention/preview": () =>
        Response.json({
          available: true,
          wouldRemove: [
            { dataset: "tank/backups", name: auto.name, label: null, createdAt: auto.createdAt, usedBytes: 9_200_000_000 },
            { dataset: "tank/backups/photos", name: auto.name, label: null, createdAt: auto.createdAt, usedBytes: 2_400_000_000 },
          ],
          reclaimBytes: 11_600_000_000,
        }),
      "PUT /api/pools/p1/retention/dataset": retention(),
    });

    fireEvent.click(dialog.getByRole("radio", { name: "Use the parent's" }));
    expect(dialog.queryByLabelText(/^Days/)).toBeNull();
    expect(await dialog.findByText("The next prune removes 2 snapshots")).toBeTruthy();
    expect(dialog.getByText(`tank/backups/photos@${auto.name}`)).toBeTruthy();
    expect(dialog.getByText(/inherits from backups/)).toBeTruthy();
    expect(posts(calls, "/api/pools/p1/retention/preview").at(-1)).toEqual({ dataset: "tank/backups", policy: null });

    fireEvent.click(dialog.getByRole("button", { name: "Save and remove 2" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/pools/p1/retention/dataset")).toEqual([{ dataset: "tank/backups", policy: null, confirmLowering: true }]);
  });

  it("starts a dataset that inherits on the parent's, with its own starting from the inherited counts", async () => {
    api({
      "GET /api/pools/p1/snapshots?dataset=tank%2Fbackups%2Fphotos": listOf("tank/backups/photos"),
      "PUT /api/pools/p1/retention/dataset": retention(),
    });
    renderApp("/pools/p1/snapshots?dataset=tank%2Fbackups%2Fphotos");
    await screen.findByText("Keeps 7 days, 4 weeks, 12 months, 3 years · from backups");
    fireEvent.click(button("Edit retention"));

    const dialog = within(await screen.findByRole("dialog", { name: "Edit retention of backups/photos" }));
    expect(dialog.getByRole<HTMLInputElement>("radio", { name: "Use the parent's" }).checked).toBe(true);
    expect(dialog.getByText("Retention of backups: 7 days, 4 weeks, 12 months, 3 years")).toBeTruthy();
    fireEvent.click(dialog.getByRole("radio", { name: "Its own" }));
    expect(field(dialog, "Months").value).toBe("12");
  });

  it("edits the pool's policy from the root dataset's scope", async () => {
    api({ "GET /api/pools/p1/snapshots?dataset=tank": listOf("tank", auto) });
    renderApp("/pools/p1/snapshots?dataset=tank");
    await screen.findByText("Keeps 7 days, 4 weeks, 6 months · pool retention");
    fireEvent.click(button("Edit retention"));

    const dialog = within(await screen.findByRole("dialog", { name: "Edit retention" }));
    expect(dialog.queryByRole("radiogroup")).toBeNull();
  });
});
