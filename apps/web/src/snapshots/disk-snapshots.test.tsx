import type { DiskDetail, SnapshotSummary } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, makeDisk, mockApi, noUnseen, renderApp, signedIn, type FetchCall } from "../../test/index.ts";
import { formatTime } from "../ui/index.ts";
import { USED_HINT } from "./disk-snapshots.tsx";
import { makeRemovalPreview, makeSnapshot, retention } from "./test-helpers.ts";

type Answers = Parameters<typeof mockApi>[0];

const awakeDisk = makeDisk({ state: { power: "awake", poolImported: true } });

const auto = makeSnapshot();
const manual = makeSnapshot({
  name: "notlost-manual-20261206T090000Z",
  label: "Before upgrade",
  kind: "manual",
  createdAt: "2026-12-06T09:00:00.000Z",
});
const held = makeSnapshot({ name: "notlost-auto-20261205T100000Z", protection: "protected", actions: ["unprotect"] });
const viewed = makeSnapshot({ name: "notlost-auto-20261204T100000Z", beingViewed: true, actions: ["protect"] });
const foreignHold = makeSnapshot({ name: "notlost-auto-20261203T100000Z", protection: "other-tag", actions: [] });
const other = makeSnapshot({ name: "zfs-auto-snap_daily-2026-12-01", kind: "other", actions: [] });
const all = [auto, manual, held, viewed, foreignHold, other];

const listOf =
  (...snapshots: SnapshotSummary[]) =>
  () =>
    Response.json({ snapshots });

function api(extra: Answers = {}, disk: DiskDetail = awakeDisk) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/disks/d1": () => Response.json(disk),
    "GET /api/disks/d1/snapshots": listOf(...all),
    "GET /api/disks/d1/retention": retention(),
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
  (...list: { name: string; ok: boolean; message: string | null }[]) =>
  () =>
    Response.json({ results: list });

describe("Disk › Snapshots", () => {
  beforeEach(installEventSource);

  it("lists the snapshots with their kind, sizes and status, and the retention", async () => {
    api();
    renderApp("/disks/d1/snapshots");

    const table = await screen.findByRole("table", { name: "Snapshots" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(all.length + 1);
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((cell) => cell.textContent.replace(USED_HINT, "")),
    ).toEqual(["", "Snapshot", "Kind", "Created", "Used", "Referenced", "Status", "Actions"]);

    const manualRow = rowOf(manual.name);
    expect(manualRow.getByText("Before upgrade")).toBeTruthy();
    expect(manualRow.getByText("notlost-manual-20261206T090000Z")).toBeTruthy();
    expect(manualRow.getByText("Manual")).toBeTruthy();
    expect(manualRow.getByText(formatTime(manual.createdAt))).toBeTruthy();
    expect(manualRow.getByText("1.2 GB")).toBeTruthy();
    expect(manualRow.getByText("800 GB")).toBeTruthy();

    expect(rowOf(auto.name).getByText("Automatic")).toBeTruthy();
    expect(rowOf(other.name).getByText("Other")).toBeTruthy();
    expect(rowOf(held.name).getByText("Protected")).toBeTruthy();
    expect(rowOf(viewed.name).getByText("Being viewed")).toBeTruthy();
    expect(rowOf(foreignHold.name).getByText("Another tag, can't release")).toBeTruthy();

    expect(screen.getByText("Keeps 7 days, 4 weeks, 6 months")).toBeTruthy();
    expect(screen.getByRole("tooltip", { hidden: true }).textContent).toBe(USED_HINT);
    expect(button("About Used").getAttribute("aria-describedby")).toBe(screen.getByRole("tooltip", { hidden: true }).id);
    for (const name of ["Take snapshot", "Remove selected", "Protect selected", "Edit retention"]) expect(button(name)).toBeTruthy();
    expect(button("Protect notlost-auto-20261207T100000Z")).toBeTruthy();
    expect(button("Unprotect notlost-auto-20261205T100000Z")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Protect notlost-auto-20261205T100000Z" })).toBeNull();
    expect(screen.queryByRole("button", { name: /zfs-auto-snap/ })).toBeNull();
  });

  it("offers Browse on every snapshot, other ones too, opening Disk › Files in it", async () => {
    api();
    const router = renderApp("/disks/d1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    for (const snapshot of all)
      expect(
        rowOf(snapshot.name)
          .getByRole("link", { name: `Browse ${snapshot.name}` })
          .getAttribute("href"),
      ).toBe(`/disks/d1/files?snapshot=${snapshot.name}`);
    fireEvent.click(rowOf(other.name).getByRole("link", { name: `Browse ${other.name}` }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/d1/files"));
    expect(router.state.location.search).toBe(`?snapshot=${other.name}`);
  });

  it("lets only unprotected NotLost snapshots that aren't being viewed be selected", async () => {
    api();
    renderApp("/disks/d1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    expect(checkbox(auto.name).disabled).toBe(false);
    expect(checkbox(manual.name).disabled).toBe(false);
    for (const snapshot of [held, viewed, foreignHold, other]) expect(checkbox(snapshot.name).disabled).toBe(true);
    expect(button("Remove selected").disabled).toBe(true);
    expect(button("Protect selected").disabled).toBe(true);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select all snapshots" }));
    expect(checkbox(auto.name).checked).toBe(true);
    expect(checkbox(manual.name).checked).toBe(true);
    for (const snapshot of [held, viewed, foreignHold, other]) expect(checkbox(snapshot.name).checked).toBe(false);
    expect(button("Remove selected").disabled).toBe(false);

    fireEvent.click(checkbox(manual.name));
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Select all snapshots" }).indeterminate).toBe(true);
  });

  it("says the disk is asleep and offers Wake disk, without asking for the list; retention still opens", async () => {
    const calls = api({ "POST /api/disks/d1/wake": () => new Response(null, { status: 202 }) }, makeDisk());
    renderApp("/disks/d1/snapshots");

    expect(await screen.findByText("The disk is asleep")).toBeTruthy();
    expect(screen.getByText("Wake Backup A to list its snapshots.")).toBeTruthy();
    expect(await screen.findByText("Keeps 7 days, 4 weeks, 6 months")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Take snapshot" })).toBeNull();
    expect(calls.some((call) => call.url === "/api/disks/d1/snapshots")).toBe(false);

    fireEvent.click(button("Wake disk"));
    await waitFor(() => expect(posts(calls, "/api/disks/d1/wake")).toHaveLength(1));
    fireEvent.click(button("Edit retention"));
    expect(await screen.findByRole("dialog", { name: "Edit retention" })).toBeTruthy();
  });

  it("shows the asleep card when the list answers that the disk is asleep", async () => {
    api({ "GET /api/disks/d1/snapshots": () => Response.json({ code: "asleep", message: "The disk is asleep." }, { status: 409 }) });
    renderApp("/disks/d1/snapshots");

    expect(await screen.findByText("Wake Backup A to list its snapshots.")).toBeTruthy();
    expect(screen.queryByText("Couldn't load the snapshots")).toBeNull();
  });

  it("says when there are no snapshots, and offers Take snapshot", async () => {
    api({ "GET /api/disks/d1/snapshots": listOf() });
    renderApp("/disks/d1/snapshots");

    expect(await screen.findByText("No snapshots yet")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Take snapshot" })).toHaveLength(2);
  });

  it("shows loading", async () => {
    api({ "GET /api/disks/d1/snapshots": () => new Promise<Response>(() => undefined) });
    renderApp("/disks/d1/snapshots");

    expect(await screen.findByText("Loading snapshots…")).toBeTruthy();
  });

  it("shows an error with Try again", async () => {
    let answers = 0;
    api({
      "GET /api/disks/d1/snapshots": () =>
        ++answers === 1
          ? Response.json({ code: "helper-unavailable", message: "The helper is not running." }, { status: 503 })
          : listOf(auto)(),
    });
    renderApp("/disks/d1/snapshots");

    expect(await screen.findByText("Couldn't load the snapshots")).toBeTruthy();
    expect(screen.getByText("The helper is not running.")).toBeTruthy();
    fireEvent.click(button("Try again"));
    expect(await screen.findByRole("table", { name: "Snapshots" })).toBeTruthy();
  });
});

describe("Disk › Snapshots: Remove snapshots", () => {
  beforeEach(installEventSource);

  const preview = makeRemovalPreview({
    removable: [{ name: auto.name, candidates: [`tank@${auto.name}`, `tank/photos@${auto.name}`], reclaimBytes: 1_000_000_000 }],
    refused: [{ name: manual.name, reason: "zfs-refused", message: "snapshot has dependent clones" }],
    totalReclaimBytes: 2_500_000_000,
  });

  async function openRemove(extra: Answers) {
    const calls = api({ "POST /api/disks/d1/snapshots/removal-preview": () => Response.json(preview), ...extra });
    renderApp("/disks/d1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });
    fireEvent.click(checkbox(auto.name));
    fireEvent.click(checkbox(manual.name));
    fireEvent.click(button("Remove selected"));
    const dialog = await screen.findByRole("dialog", { name: "Remove snapshots?" });
    await within(dialog).findByText("Removes 1 snapshot");
    return { calls, dialog: within(dialog) };
  }

  it("lists the dry run: what goes, what is refused and why, the space freed, and that it is audited", async () => {
    const { calls, dialog } = await openRemove({});

    expect(posts(calls, "/api/disks/d1/snapshots/removal-preview").at(-1)).toEqual({ names: [auto.name, manual.name] });
    const removes = within(dialog.getByRole("region", { name: "Snapshots to remove" }));
    expect(removes.getByText(auto.name)).toBeTruthy();
    expect(dialog.getByText("Space freed: 2.5 GB")).toBeTruthy();
    const refused = within(dialog.getByRole("region", { name: "Snapshots that can't be removed" }));
    expect(refused.getByText("Before upgrade")).toBeTruthy();
    expect(refused.getByText("ZFS refused: snapshot has dependent clones")).toBeTruthy();
    expect(dialog.getByText(/This action is recorded in the audit log\./)).toBeTruthy();
    expect(dialog.getByRole("button", { name: "Remove snapshots" }).className).toContain("bg-danger");
    expect(posts(calls, "/api/disks/d1/snapshots/remove")).toHaveLength(0);
  });

  it.each([
    ["protected", "It is protected. Unprotect it first."],
    ["being-viewed", "It is open in Files. Close it there first."],
    ["not-notlost", "It wasn't taken by NotLost, so NotLost doesn't remove it."],
    ["not-found", "It no longer exists."],
  ] as const)("says in plain words why a %s snapshot is refused", async (reason, text) => {
    api({
      "POST /api/disks/d1/snapshots/removal-preview": () =>
        Response.json(makeRemovalPreview({ refused: [{ name: auto.name, reason, message: "refused" }] })),
    });
    renderApp("/disks/d1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });
    fireEvent.click(checkbox(auto.name));
    fireEvent.click(button("Remove selected"));

    const dialog = within(await screen.findByRole("dialog", { name: "Remove snapshots?" }));
    expect(await dialog.findByText(text)).toBeTruthy();
    expect(dialog.getByRole<HTMLButtonElement>("button", { name: "Remove snapshots" }).disabled).toBe(true);
  });

  it("removes the removable ones and closes when all went", async () => {
    const { calls, dialog } = await openRemove({
      "POST /api/disks/d1/snapshots/remove": results({ name: auto.name, ok: true, message: null }),
    });

    fireEvent.click(dialog.getByRole("button", { name: "Remove snapshots" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/disks/d1/snapshots/remove")).toEqual([{ names: [auto.name] }]);
    expect(checkbox(manual.name).checked).toBe(true);
    expect(checkbox(auto.name).checked).toBe(false);
  });

  it("shows each failure with ZFS's message, and tries the failed ones again", async () => {
    const { calls, dialog } = await openRemove({
      "POST /api/disks/d1/snapshots/remove": results({ name: auto.name, ok: false, message: "dataset is busy" }),
    });

    fireEvent.click(dialog.getByRole("button", { name: "Remove snapshots" }));
    const failed = within(await screen.findByRole("dialog", { name: "Remove snapshots" }));
    expect(failed.getByText("Couldn't remove 1 snapshot")).toBeTruthy();
    expect(failed.getByText("dataset is busy")).toBeTruthy();

    fireEvent.click(failed.getByRole("button", { name: "Try again" }));
    await screen.findByRole("dialog", { name: "Remove snapshots?" });
    await waitFor(() => expect(posts(calls, "/api/disks/d1/snapshots/removal-preview").at(-1)).toEqual({ names: [auto.name] }));
  });

  it("shows a failed request in an alert", async () => {
    const { dialog } = await openRemove({
      "POST /api/disks/d1/snapshots/remove": () => Response.json({ code: "disk-busy", message: "The disk is busy." }, { status: 409 }),
    });

    fireEvent.click(dialog.getByRole("button", { name: "Remove snapshots" }));
    expect(await dialog.findByText("The disk is busy.")).toBeTruthy();
    expect(dialog.getByText("Couldn't remove the snapshots")).toBeTruthy();
  });
});

describe("Disk › Snapshots: Protect and Unprotect", () => {
  beforeEach(installEventSource);

  it("protects a row", async () => {
    const calls = api({ "POST /api/disks/d1/snapshots/protect": results({ name: auto.name, ok: true, message: null }) });
    renderApp("/disks/d1/snapshots");

    fireEvent.click(await screen.findByRole("button", { name: `Protect ${auto.name}` }));
    await waitFor(() => expect(posts(calls, "/api/disks/d1/snapshots/protect")).toEqual([{ names: [auto.name] }]));
  });

  it("protects the selected snapshots", async () => {
    const calls = api({
      "POST /api/disks/d1/snapshots/protect": results(
        { name: auto.name, ok: true, message: null },
        { name: manual.name, ok: true, message: null },
      ),
    });
    renderApp("/disks/d1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    fireEvent.click(screen.getByRole("checkbox", { name: "Select all snapshots" }));
    fireEvent.click(button("Protect selected"));
    await waitFor(() => expect(posts(calls, "/api/disks/d1/snapshots/protect")).toEqual([{ names: [auto.name, manual.name] }]));
  });

  it("shows ZFS's message when protecting fails, with Try again", async () => {
    const calls = api({ "POST /api/disks/d1/snapshots/protect": results({ name: auto.name, ok: false, message: "tag already exists" }) });
    renderApp("/disks/d1/snapshots");

    fireEvent.click(await screen.findByRole("button", { name: `Protect ${auto.name}` }));
    const alert = within(await screen.findByRole("alert"));
    expect(alert.getByText("Couldn't protect 1 snapshot")).toBeTruthy();
    expect(alert.getByText(/tag already exists/)).toBeTruthy();

    fireEvent.click(alert.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(posts(calls, "/api/disks/d1/snapshots/protect")).toHaveLength(2));
  });

  it("asks before unprotecting, then unprotects", async () => {
    const calls = api({ "POST /api/disks/d1/snapshots/unprotect": results({ name: held.name, ok: true, message: null }) });
    renderApp("/disks/d1/snapshots");

    fireEvent.click(await screen.findByRole("button", { name: `Unprotect ${held.name}` }));
    const dialog = within(await screen.findByRole("dialog", { name: `Unprotect ${held.name}?` }));
    expect(posts(calls, "/api/disks/d1/snapshots/unprotect")).toHaveLength(0);
    fireEvent.click(dialog.getByRole("button", { name: "Unprotect" }));
    await waitFor(() => expect(posts(calls, "/api/disks/d1/snapshots/unprotect")).toEqual([{ names: [held.name] }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("cancels an unprotect without sending it", async () => {
    const calls = api();
    renderApp("/disks/d1/snapshots");

    fireEvent.click(await screen.findByRole("button", { name: `Unprotect ${held.name}` }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/disks/d1/snapshots/unprotect")).toHaveLength(0);
  });
});

describe("Disk › Snapshots: Take snapshot", () => {
  beforeEach(installEventSource);

  it("takes a snapshot with the trimmed label, then closes", async () => {
    const created = makeSnapshot({ name: "notlost-manual-20261207T120000Z", kind: "manual", label: "Before move" });
    const calls = api({ "POST /api/disks/d1/snapshots": () => Response.json(created, { status: 201 }) });
    renderApp("/disks/d1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    fireEvent.click(button("Take snapshot"));
    const dialog = within(await screen.findByRole("dialog", { name: "Take snapshot" }));
    const label = dialog.getByLabelText<HTMLInputElement>(/Label/);
    expect(label.maxLength).toBe(200);
    fireEvent.change(label, { target: { value: "  Before move  " } });
    fireEvent.click(dialog.getByRole("button", { name: "Take snapshot" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/disks/d1/snapshots")).toEqual([{ label: "Before move" }]);
  });

  it("sends no label when it is left empty", async () => {
    const calls = api({ "POST /api/disks/d1/snapshots": () => Response.json(makeSnapshot(), { status: 201 }) });
    renderApp("/disks/d1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    fireEvent.click(button("Take snapshot"));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Take snapshot" }));
    await waitFor(() => expect(posts(calls, "/api/disks/d1/snapshots")).toEqual([{}]));
  });

  it("shows ZFS's message when it fails, and tries again", async () => {
    const calls = api({
      "POST /api/disks/d1/snapshots": () => Response.json({ code: "zfs-failed", message: "out of space" }, { status: 502 }),
    });
    renderApp("/disks/d1/snapshots");
    await screen.findByRole("table", { name: "Snapshots" });

    fireEvent.click(button("Take snapshot"));
    const dialog = within(await screen.findByRole("dialog", { name: "Take snapshot" }));
    fireEvent.click(dialog.getByRole("button", { name: "Take snapshot" }));
    expect(await dialog.findByText("out of space")).toBeTruthy();
    expect(dialog.getByText("Couldn't take the snapshot")).toBeTruthy();

    fireEvent.click(dialog.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(posts(calls, "/api/disks/d1/snapshots")).toHaveLength(2));
  });
});

async function openRetention(extra: Answers = {}, disk: DiskDetail = awakeDisk) {
  const calls = api(extra, disk);
  renderApp("/disks/d1/snapshots");
  await screen.findByText("Keeps 7 days, 4 weeks, 6 months");
  fireEvent.click(button("Edit retention"));
  const dialog = within(await screen.findByRole("dialog", { name: "Edit retention" }));
  return { calls, dialog };
}
const field = (dialog: Pick<typeof screen, "getByLabelText">, name: string) =>
  dialog.getByLabelText<HTMLInputElement>(new RegExp(`^${name}`));

describe("Disk › Snapshots: Edit retention", () => {
  beforeEach(installEventSource);

  it("saves a raised policy with a plain Save and no preview", async () => {
    const { calls, dialog } = await openRetention({ "PUT /api/disks/d1/retention": retention(14, 4, 6) });
    expect(field(dialog, "Days").value).toBe("7");
    expect(field(dialog, "Weeks").value).toBe("4");
    expect(field(dialog, "Months").value).toBe("6");

    fireEvent.change(field(dialog, "Days"), { target: { value: "14" } });
    const save = dialog.getByRole("button", { name: "Save" });
    expect(save.className).not.toContain("bg-danger");
    fireEvent.click(save);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/disks/d1/retention")).toEqual([{ days: 14, weeks: 4, months: 6 }]);
    expect(posts(calls, "/api/disks/d1/retention/preview")).toHaveLength(0);
    expect(await screen.findByText("Keeps 14 days, 4 weeks, 6 months")).toBeTruthy();
  });

  it("lists what the next prune would remove when a count is lowered, and confirms the lowering on Save", async () => {
    const { calls, dialog } = await openRetention({
      "POST /api/disks/d1/retention/preview": () =>
        Response.json({
          available: true,
          wouldRemove: [{ name: auto.name, label: null, createdAt: auto.createdAt, usedBytes: 1_200_000_000 }],
          reclaimBytes: 3_000_000_000,
        }),
      "PUT /api/disks/d1/retention": retention(7, 1, 6),
    });

    fireEvent.change(field(dialog, "Weeks"), { target: { value: "1" } });
    expect(await dialog.findByText("The next prune removes 1 snapshot")).toBeTruthy();
    const list = within(dialog.getByRole("list", { name: "Snapshots the next prune removes" }));
    expect(list.getAllByText(auto.name).length).toBeGreaterThan(0);
    expect(dialog.getByText("Space freed: 3.0 GB")).toBeTruthy();
    expect(posts(calls, "/api/disks/d1/retention/preview").at(-1)).toEqual({ days: 7, weeks: 1, months: 6 });

    const save = dialog.getByRole("button", { name: "Save" });
    expect(save.className).toContain("bg-danger");
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/api/disks/d1/retention")).toEqual([{ days: 7, weeks: 1, months: 6, confirmLowering: true }]);
  });

  it("says the list can't be shown while the disk is asleep, and still saves", async () => {
    const { calls, dialog } = await openRetention(
      {
        "POST /api/disks/d1/retention/preview": () => Response.json({ available: false }),
        "PUT /api/disks/d1/retention": retention(3, 4, 6),
      },
      makeDisk(),
    );

    fireEvent.change(field(dialog, "Days"), { target: { value: "3" } });
    expect(await dialog.findByText(/can't be listed until the disk is awake/)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts(calls, "/api/disks/d1/retention")).toEqual([{ days: 3, weeks: 4, months: 6, confirmLowering: true }]));
  });

  it("asks for at least one count of 1 or more, and for whole numbers up to 999", async () => {
    const { calls, dialog } = await openRetention();

    for (const name of ["Days", "Weeks", "Months"]) fireEvent.change(field(dialog, name), { target: { value: "0" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByText("At least one count must be 1 or more.")).toBeTruthy();

    fireEvent.change(field(dialog, "Months"), { target: { value: "1000" } });
    expect(dialog.getByText("Enter a whole number from 0 to 999.")).toBeTruthy();
    expect(posts(calls, "/api/disks/d1/retention")).toHaveLength(0);
  });

  it("shows a failed save", async () => {
    const { dialog } = await openRetention({
      "PUT /api/disks/d1/retention": () => Response.json({ code: "internal", message: "The database is busy." }, { status: 500 }),
    });

    fireEvent.change(field(dialog, "Days"), { target: { value: "8" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(await dialog.findByText("The database is busy.")).toBeTruthy();
  });
});
