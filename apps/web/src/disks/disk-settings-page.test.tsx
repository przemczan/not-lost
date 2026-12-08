import type { DiskDetail } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { installEventSource, makeDisk } from "./test-helpers.ts";

const base = {
  "GET /api/session": signedIn,
  "GET /api/notices/summary": noUnseen,
  "GET /api/disks/d1": () => Response.json(makeDisk()),
};
const label = () => screen.getByLabelText<HTMLInputElement>(/Label/);
const save = () => screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" });
const removeButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Remove disk…" });
const withRemove = (remove: Partial<DiskDetail["remove"]>) => {
  const disk = makeDisk();
  return { ...disk, remove: { ...disk.remove, ...remove } };
};
const patched = (calls: { method: string; body: string | undefined }[]) => calls.find((call) => call.method === "PATCH")?.body;

describe("Disk › Settings", () => {
  beforeEach(installEventSource);

  it("shows the label, the sleep settings and the identity, without Pool, GUID or Retention", async () => {
    mockApi(base);
    renderApp("/disks/d1/settings");

    expect((await screen.findByLabelText<HTMLInputElement>(/Label/)).value).toBe("Backup A");
    expect(screen.getByRole<HTMLInputElement>("switch", { name: "Sleep when the queue is empty" }).checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>("switch", { name: "Spin the disk down when it sleeps" }).checked).toBe(true);
    expect(screen.getByText("Fingerprint", { selector: "dt" }).nextElementSibling?.textContent).toBe("1058:2621:WX12");
    expect(screen.getByText("USB port", { selector: "dt" }).nextElementSibling?.textContent).toBe("2-1");
    expect(screen.getByText("Model", { selector: "dt" }).nextElementSibling?.textContent).toBe("WD Elements 2TB");
    expect(screen.queryByText("Pool", { selector: "dt" })).toBeNull();
    expect(screen.queryByText("GUID")).toBeNull();
    expect(screen.queryByText("1234567890123456789")).toBeNull();
    expect(screen.queryByText(/Retention/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Edit in Snapshots" })).toBeNull();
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

  describe("Remove disk", () => {
    it("lists the pools removed and kept, and that their retention goes with them", async () => {
      mockApi({
        ...base,
        "GET /api/disks/d1": () =>
          Response.json(
            withRemove({
              poolsRemoved: [{ id: "p1", name: "tank", jobCount: 0 }],
              poolsKept: [{ id: "p9", name: "media", sideUnknown: false }],
            }),
          ),
      });
      renderApp("/disks/d1/settings");

      await screen.findByLabelText(/Label/);
      expect(screen.getByText(/Nothing on the disk is wiped/)).toBeTruthy();
      fireEvent.click(removeButton());

      const dialog = await screen.findByRole("dialog");
      expect(within(dialog).getByText("Pools removed from NotLost")).toBeTruthy();
      expect(within(dialog).getByText("tank")).toBeTruthy();
      expect(within(dialog).getByText("Mirrors kept, degraded")).toBeTruthy();
      expect(within(dialog).getByText(/media/)).toBeTruthy();
      expect(within(dialog).getByText(/retention \(snapshot settings\) goes with them; their data stays on the disk/)).toBeTruthy();
    });

    it("removes the disk and goes to the Disks list", async () => {
      const calls = mockApi({
        ...base,
        "GET /api/disks": () => Response.json({ disks: [] }),
        "POST /api/disks/d1/remove": () => Response.json({ poolsRemoved: [{ id: "p1", name: "tank" }], poolsKept: [] }),
      });
      renderApp("/disks/d1/settings");

      await screen.findByLabelText(/Label/);
      fireEvent.click(removeButton());
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove disk" }));

      expect(await screen.findByRole("heading", { name: "Disks" })).toBeTruthy();
      expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/api/disks/d1/remove"))).toBe(true);
    });

    it("disables the button and links each pool with sync jobs to its Sync jobs", async () => {
      mockApi({
        ...base,
        "GET /api/disks/d1": () =>
          Response.json(
            withRemove({
              blocked: "has-jobs",
              jobCount: 3,
              poolsRemoved: [
                { id: "p1", name: "tank", jobCount: 2 },
                { id: "p2", name: "media", jobCount: 1 },
                { id: "p3", name: "empty", jobCount: 0 },
              ],
            }),
          ),
      });
      renderApp("/disks/d1/settings");

      await screen.findByLabelText(/Label/);
      expect(removeButton().disabled).toBe(true);
      expect(screen.getByText(/Delete or move the 3 sync jobs of/)).toBeTruthy();
      expect(screen.getByRole("link", { name: "tank" }).getAttribute("href")).toBe("/pools/p1/jobs");
      expect(screen.getByRole("link", { name: "media" }).getAttribute("href")).toBe("/pools/p2/jobs");
      expect(screen.queryByRole("link", { name: "empty" })).toBeNull();
    });

    it("shows the reason of another block", async () => {
      mockApi({ ...base, "GET /api/disks/d1": () => Response.json(withRemove({ blocked: "last-good-side" })) });
      renderApp("/disks/d1/settings");

      await screen.findByLabelText(/Label/);
      expect(removeButton().disabled).toBe(true);
      expect(screen.getByText(/holds the only up-to-date side of a mirrored pool/)).toBeTruthy();
    });

    it("names only the kept mirrors whose side on the disk is unknown", async () => {
      mockApi({
        ...base,
        "GET /api/disks/d1": () =>
          Response.json(
            withRemove({
              blocked: "side-unknown",
              poolsKept: [
                { id: "p8", name: "photos", sideUnknown: false },
                { id: "p9", name: "media", sideUnknown: true },
              ],
            }),
          ),
      });
      renderApp("/disks/d1/settings");

      await screen.findByLabelText(/Label/);
      expect(removeButton().disabled).toBe(true);
      expect(screen.getByText("Wake media once first, so NotLost knows its side on this disk.")).toBeTruthy();
    });

    it("shows the server's message in the dialog when the export fails", async () => {
      mockApi({
        ...base,
        "POST /api/disks/d1/remove": () => Response.json({ code: "export-failed", message: "Couldn't export tank." }, { status: 502 }),
      });
      renderApp("/disks/d1/settings");

      await screen.findByLabelText(/Label/);
      fireEvent.click(removeButton());
      const dialog = await screen.findByRole("dialog");
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove disk" }));

      expect(await within(dialog).findByText("Couldn't export tank.")).toBeTruthy();
      expect(screen.queryByRole("heading", { name: "Disks" })).toBeNull();
    });
  });
});
