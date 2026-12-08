import { fireEvent, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { installEventSource, makeDisk } from "./test-helpers.ts";

const base = {
  "GET /api/session": signedIn,
  "GET /api/notices/summary": noUnseen,
  "GET /api/disks/d1": () => Response.json(makeDisk()),
  "GET /api/pools/p1/retention": () =>
    Response.json({
      disk: { days: 7, weeks: 1, months: 6, years: 0 },
      datasets: [
        { path: "backups", policy: { days: 7, weeks: 4, months: 12, years: 3 } },
        { path: "pve", policy: { days: 14, weeks: 0, months: 0, years: 0 } },
      ],
    }),
};
const label = () => screen.getByLabelText<HTMLInputElement>(/Label/);
const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" });
const patched = (calls: { method: string; body: string | undefined }[]) => calls.find((call) => call.method === "PATCH")?.body;

describe("Disk › Settings", () => {
  beforeEach(installEventSource);

  it("shows the label, the sleep settings and the identity, with the retention and Edit in Snapshots", async () => {
    mockApi(base);
    renderApp("/disks/d1/settings");

    expect((await screen.findByLabelText<HTMLInputElement>(/Label/)).value).toBe("Backup A");
    expect(screen.getByRole<HTMLInputElement>("switch", { name: "Sleep when the queue is empty" }).checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>("switch", { name: "Spin the disk down when it sleeps" }).checked).toBe(true);
    expect(screen.getByText("1058:2621:WX12")).toBeTruthy();
    expect(screen.getByText("2-1")).toBeTruthy();
    expect(screen.getByText("1234567890123456789")).toBeTruthy();
    expect(await screen.findByText("7 days, 1 week, 6 months, 0 years")).toBeTruthy();
    expect(screen.getByText("2 datasets have their own: backups and pve")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Edit in Snapshots" }).getAttribute("href")).toBe("/disks/d1/snapshots");
  });

  it("shows an em dash for Retention, still linking to Snapshots, until it loads", async () => {
    mockApi({ ...base, "GET /api/pools/p1/retention": () => new Promise<Response>(() => undefined) });
    renderApp("/disks/d1/settings");

    const link = await screen.findByRole("link", { name: "Edit in Snapshots" });
    expect(link.getAttribute("href")).toBe("/disks/d1/snapshots");
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("saves the trimmed label and the sleep settings, then says so", async () => {
    const calls = mockApi({ ...base, "PATCH /api/disks/d1": () => Response.json(makeDisk({ label: "Photos", sleepWhenIdle: false })) });
    renderApp("/disks/d1/settings");

    await screen.findByLabelText(/Label/);
    fireEvent.change(label(), { target: { value: "  Photos  " } });
    fireEvent.click(screen.getByRole("switch", { name: "Sleep when the queue is empty" }));
    fireEvent.click(screen.getByRole("switch", { name: "Spin the disk down when it sleeps" }));
    fireEvent.click(save());

    expect(await screen.findByText("The changes are saved.")).toBeTruthy();
    expect(JSON.parse(patched(calls) ?? "{}")).toEqual({ label: "Photos", sleepWhenIdle: false, spinDownOnSleep: false });
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
  ])("asks for a label when it is %s, without saving", async (_, value) => {
    const calls = mockApi(base);
    renderApp("/disks/d1/settings");

    await screen.findByLabelText(/Label/);
    fireEvent.change(label(), { target: { value } });
    fireEvent.click(save());

    expect(await screen.findByText("Enter a label.")).toBeTruthy();
    expect(label().getAttribute("aria-invalid")).toBe("true");
    expect(patched(calls)).toBeUndefined();
  });

  it("shows a label that is in use as a field error", async () => {
    mockApi({
      ...base,
      "PATCH /api/disks/d1": () => Response.json({ code: "label-in-use", message: "A disk is already called Photos." }, { status: 409 }),
    });
    renderApp("/disks/d1/settings");

    await screen.findByLabelText(/Label/);
    fireEvent.change(label(), { target: { value: "Photos" } });
    fireEvent.click(save());

    expect(await screen.findByText("A disk is already called Photos.")).toBeTruthy();
    expect(label().getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(label(), { target: { value: "Photos 2" } });
    expect(screen.queryByText("A disk is already called Photos.")).toBeNull();
    expect(screen.queryByText("Couldn't save the changes")).toBeNull();
    expect(label().getAttribute("aria-invalid")).not.toBe("true");
  });

  it("is busy while saving", async () => {
    mockApi({ ...base, "PATCH /api/disks/d1": () => new Promise<Response>(() => undefined) });
    renderApp("/disks/d1/settings");

    await screen.findByLabelText(/Label/);
    fireEvent.click(save());

    await waitFor(() => expect(save().getAttribute("aria-busy")).toBe("true"));
  });

  it("shows another failure in an alert", async () => {
    mockApi({
      ...base,
      "PATCH /api/disks/d1": () => Response.json({ code: "internal", message: "The database is busy." }, { status: 500 }),
    });
    renderApp("/disks/d1/settings");

    await screen.findByLabelText(/Label/);
    fireEvent.click(save());

    expect(await screen.findByText("The database is busy.")).toBeTruthy();
  });

  it("keeps the header while loading, and shows an error with Try again", async () => {
    let answers = 0;
    mockApi({
      ...base,
      "GET /api/disks/d1": () =>
        ++answers === 1 ? Response.json({ code: "internal", message: "Not now." }, { status: 500 }) : Response.json(makeDisk()),
    });
    renderApp("/disks/d1/settings");

    expect(await screen.findByText("Not now.")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Disk sections" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByLabelText(/Label/)).toBeTruthy();
  });

  it("shows loading", async () => {
    mockApi({ ...base, "GET /api/disks/d1": () => new Promise<Response>(() => undefined) });
    renderApp("/disks/d1/settings");

    expect(await screen.findByText("Loading disk…")).toBeTruthy();
  });
});
