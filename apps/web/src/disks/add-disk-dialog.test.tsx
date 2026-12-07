import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { installEventSource, makeAddition, makeDisk, makeUsbDisk, MockEventSource, summaryOf } from "./test-helpers.ts";

const base = {
  "GET /api/session": signedIn,
  "GET /api/notices/summary": noUnseen,
  "GET /api/disks": () => Response.json({ disks: [summaryOf(makeDisk())] }),
};

const devices =
  (...list: ReturnType<typeof makeUsbDisk>[]) =>
  () =>
    Response.json({ devices: list });
const started = () => Response.json({ additionId: "a1" }, { status: 202 });

async function pick(name: RegExp | string, label = "Backup A") {
  fireEvent.click(await screen.findByRole("radio", { name }));
  fireEvent.change(screen.getByLabelText(/Label/), { target: { value: label } });
}

async function begin() {
  await pick(/WD Elements/);
  fireEvent.click(addButton());
}

const addButton = () => within(screen.getByRole("dialog")).getByRole<HTMLButtonElement>("button", { name: "Add disk" });

describe("Add disk", () => {
  beforeEach(installEventSource);

  it("lists the USB disks with model, serial, port and size, and starts the addition with the trimmed label", async () => {
    const calls = mockApi({
      ...base,
      "GET /api/usb-disks": devices(makeUsbDisk(), makeUsbDisk({ busId: "3-2", serial: "ZZ9", model: "Seagate" })),
      "POST /api/disk-additions": started,
      "GET /api/disk-additions/a1": () => Response.json(makeAddition()),
    });
    renderApp("/disks/new");

    const radio = await screen.findByRole("radio", { name: /WD Elements 2TB/ });
    expect(screen.getByText(/Serial WX12 · Port 2-1 · 2\.0 TB/)).toBeTruthy();
    expect(screen.queryByText(/no serial number/)).toBeNull();
    fireEvent.click(radio);
    fireEvent.change(screen.getByLabelText(/Label/), { target: { value: "  Backup A  " } });
    fireEvent.click(addButton());

    expect(await screen.findByRole("list", { name: "Reading the disk" })).toBeTruthy();
    const post = calls.find((call) => call.method === "POST" && call.url === "/api/disk-additions");
    expect(JSON.parse(post?.body ?? "{}")).toEqual({ busId: "2-1", label: "Backup A" });
  });

  it("explains a disk with no serial", async () => {
    mockApi({ ...base, "GET /api/usb-disks": devices(makeUsbDisk({ serial: "" })) });
    renderApp("/disks/new");

    fireEvent.click(await screen.findByRole("radio"));
    expect(screen.getByText(/recognised by vendor, product and USB port and checked by pool GUID/)).toBeTruthy();
    expect(screen.getByText(/asks for a confirmation/)).toBeTruthy();
  });

  it("shows added disks disabled with their label", async () => {
    mockApi({
      ...base,
      "GET /api/usb-disks": devices(makeUsbDisk({ addedAs: "Backup A" }), makeUsbDisk({ busId: "3-2", serial: "ZZ9", model: "Seagate" })),
    });
    renderApp("/disks/new");

    const added = await screen.findByRole<HTMLInputElement>("radio", { name: /WD Elements 2TB/ });
    expect(added.disabled).toBe(true);
    expect(screen.getByText(/Added as Backup A/)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /Seagate/ }).disabled).toBe(false);
  });

  it("asks for a label before it adds", async () => {
    const calls = mockApi({ ...base, "GET /api/usb-disks": devices(makeUsbDisk()) });
    renderApp("/disks/new");

    fireEvent.click(await screen.findByRole("radio"));
    fireEvent.click(addButton());

    expect(await screen.findByText("Enter a label.")).toBeTruthy();
    expect(calls.some((call) => call.method === "POST")).toBe(false);
  });

  it("shows a label that is in use as a field error", async () => {
    mockApi({
      ...base,
      "GET /api/usb-disks": devices(makeUsbDisk()),
      "POST /api/disk-additions": () =>
        Response.json({ code: "label-in-use", message: "A disk is already called Backup A." }, { status: 409 }),
    });
    renderApp("/disks/new");

    await pick(/WD Elements/);
    fireEvent.click(addButton());

    expect(await screen.findByText("A disk is already called Backup A.")).toBeTruthy();
    expect(screen.getByLabelText(/Label/).getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(screen.getByLabelText(/Label/), { target: { value: "Backup C" } });
    expect(screen.queryByText("A disk is already called Backup A.")).toBeNull();
    expect(screen.queryByText("Couldn't add the disk")).toBeNull();
  });

  it.each([
    ["already-added", "This disk is already added as Backup B."],
    ["not-listed", "The host no longer sees this disk."],
  ])("lists the USB disks again when the server answers %s", async (code, message) => {
    const calls = mockApi({
      ...base,
      "GET /api/usb-disks": () =>
        Response.json({ devices: [makeUsbDisk({ addedAs: calls.some((call) => call.method === "POST") ? "Backup B" : null })] }),
      "POST /api/disk-additions": () => Response.json({ code, message }, { status: 409 }),
    });
    renderApp("/disks/new");

    await begin();
    expect(await screen.findByText(message)).toBeTruthy();
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/usb-disks").length).toBe(2));
    expect(await screen.findByText(/Added as Backup B/)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /WD Elements/ }).disabled).toBe(true);
    expect(addButton().disabled).toBe(true);
  });

  it("says when no new disk is found, and looks again", async () => {
    let looks = 0;
    mockApi({
      ...base,
      "GET /api/usb-disks": () => {
        looks += 1;
        return Response.json({ devices: looks === 1 ? [] : [makeUsbDisk()] });
      },
    });
    renderApp("/disks/new");

    expect(await screen.findByText("No new disk found")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("radio")).toBeTruthy();
  });

  it("says no new disk is found when every disk is already added, and still lists them disabled", async () => {
    mockApi({ ...base, "GET /api/usb-disks": devices(makeUsbDisk({ addedAs: "Backup A" })) });
    renderApp("/disks/new");

    expect(await screen.findByText("No new disk found")).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /WD Elements/ }).disabled).toBe(true);
    expect(screen.getByText(/Added as Backup A/)).toBeTruthy();
    expect(screen.queryByLabelText(/Label/)).toBeNull();
    expect(addButton().disabled).toBe(true);
  });

  it("shows an error when the USB disks can't be listed", async () => {
    mockApi({ ...base, "GET /api/usb-disks": () => Response.json({ code: "internal", message: "The helper is down." }, { status: 500 }) });
    renderApp("/disks/new");

    expect(await screen.findByText("The helper is down.")).toBeTruthy();
  });

  it("goes back to Disks on Cancel", async () => {
    mockApi({ ...base, "GET /api/usb-disks": devices(makeUsbDisk()) });
    const router = renderApp("/disks/new");

    await screen.findByRole("radio");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/disks"));
  });

  describe("reading the disk", () => {
    it("shows the steps and follows the live addition", async () => {
      mockApi({
        ...base,
        "GET /api/usb-disks": devices(makeUsbDisk()),
        "POST /api/disk-additions": started,
        "GET /api/disk-additions/a1": () => Response.json(makeAddition({ step: "powering-on" })),
      });
      renderApp("/disks/new");
      await begin();

      const steps = await screen.findByRole("list", { name: "Reading the disk" });
      expect(steps.textContent).toContain("Waking the disk");
      expect(steps.textContent).toContain("Waiting for the pool");
      expect(steps.textContent).toContain("Finding the pool");
      expect(screen.getByText("Waking the disk").closest("li")?.getAttribute("aria-current")).toBe("step");

      act(() =>
        MockEventSource.at("/api/disks/events").emit("disk.addition", {
          type: "disk.addition",
          addition: makeAddition({ step: "finding-pool" }),
        }),
      );
      await waitFor(() => expect(screen.getByText("Finding the pool").closest("li")?.getAttribute("aria-current")).toBe("step"));
    });

    it("shows the pool found, with Create sync job and Open disk", async () => {
      mockApi({
        ...base,
        "GET /api/usb-disks": devices(makeUsbDisk()),
        "POST /api/disk-additions": started,
        "GET /api/disk-additions/a1": () =>
          Response.json(makeAddition({ status: "found", step: null, diskId: "d9", poolName: "tank", poolGuid: "42" })),
      });
      const router = renderApp("/disks/new");
      await begin();

      expect(await screen.findByText("Pool found")).toBeTruthy();
      expect(within(screen.getByRole("dialog")).getByText("tank")).toBeTruthy();
      expect(screen.getByText("42")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Create sync job" }));
      await waitFor(() => expect(router.state.location.pathname + router.state.location.search).toBe("/jobs/new?diskId=d9"));
    });

    it("opens the new disk", async () => {
      mockApi({
        ...base,
        "GET /api/usb-disks": devices(makeUsbDisk()),
        "POST /api/disk-additions": started,
        "GET /api/disk-additions/a1": () =>
          Response.json(makeAddition({ status: "found", step: null, diskId: "d9", poolName: "tank", poolGuid: "42" })),
      });
      const router = renderApp("/disks/new");
      await begin();

      fireEvent.click(await screen.findByRole("button", { name: "Open disk" }));
      await waitFor(() => expect(router.state.location.pathname).toBe("/disks/d9"));
    });

    it.each([
      ["no-pool", "No pool found on this disk", "There is no ZFS pool on it."],
      ["several-pools", "More than one pool on this disk", "It has two pools: tank and vault."],
      ["already-added", "This disk is already added", "Its pool is on Backup B."],
    ] as const)("refuses with %s and its reason", async (code, title, message) => {
      mockApi({
        ...base,
        "GET /api/usb-disks": devices(makeUsbDisk()),
        "POST /api/disk-additions": started,
        "GET /api/disk-additions/a1": () => Response.json(makeAddition({ status: "refused", step: null, refusal: { code, message } })),
      });
      renderApp("/disks/new");
      await begin();

      expect(await screen.findByText(title)).toBeTruthy();
      expect(screen.getByText(message)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Open disk" })).toBeNull();
    });

    it("shows a failure as an error alert", async () => {
      mockApi({
        ...base,
        "GET /api/usb-disks": devices(makeUsbDisk()),
        "POST /api/disk-additions": started,
        "GET /api/disk-additions/a1": () =>
          Response.json(makeAddition({ status: "refused", step: null, refusal: { code: "failed", message: "The disk did not answer." } })),
      });
      renderApp("/disks/new");
      await begin();

      expect(await screen.findByText("The disk did not answer.")).toBeTruthy();
      expect(screen.getByText("Couldn't read the disk")).toBeTruthy();
    });

    it("goes back to the list of disks with Back", async () => {
      mockApi({
        ...base,
        "GET /api/usb-disks": devices(makeUsbDisk()),
        "POST /api/disk-additions": started,
        "GET /api/disk-additions/a1": () =>
          Response.json(makeAddition({ status: "refused", step: null, refusal: { code: "no-pool", message: "No pool." } })),
      });
      renderApp("/disks/new");
      await begin();

      fireEvent.click(await screen.findByRole("button", { name: "Back" }));
      expect(await screen.findByRole("radio")).toBeTruthy();
    });
  });
});
