import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installEventSource, mockApi, renderApp } from "../../test/index.ts";
import { createQueryClient } from "../app.tsx";
import { PropertiesDrawer } from "./properties-drawer.tsx";
import {
  bodyOf,
  browsed,
  button,
  choose,
  datasets,
  imported,
  makeProperties,
  posts,
  PROPERTIES_URL,
  reading,
  refuse,
  refuseProperty,
  serve,
  type Answers,
} from "./test-helpers.ts";

const answer =
  (properties = makeProperties()) =>
  () =>
    Response.json(properties);
const drawer = () => within(screen.getByRole("dialog", { name: "Properties" }));
const row = (name: string) => within(drawer().getByRole("group", { name }));
const control = (role: string, name: string) => drawer().getByRole<HTMLInputElement>(role, { name });
const select = (name: string) => drawer().getByRole<HTMLSelectElement>("combobox", { name });
const textbox = (name: string) => control("textbox", name);
const box = (rowName: string, name: string) => row(rowName).getByRole<HTMLInputElement>("checkbox", { name });
const save = () => button("Save changes");

/** Pool › Datasets with `tank/backups` (or `dataset`) and its drawer open. */
async function openDrawer(extra: Answers = {}, dataset = "tank/backups", pool = imported) {
  const calls = serve(pool, datasets, { [`GET ${PROPERTIES_URL}`]: answer(), ...extra });
  renderApp("/pools/p1/datasets");
  await choose(dataset, "Properties");
  await screen.findByRole("group", { name: "Compression" });
  return calls;
}

describe("Properties drawer", () => {
  beforeEach(installEventSource);

  it("shows each property with its control and source, Inherit only where it is set here", async () => {
    const calls = await openDrawer();

    expect(drawer().getByText("tank/backups")).toBeTruthy();
    expect(calls.some((call) => call.url === `${PROPERTIES_URL}?dataset=tank%2Fbackups`)).toBe(true);
    expect(select("Compression").value).toBe("lz4");
    expect(Array.from(select("Compression").options, (option) => option.textContent)).toEqual(["Off", "lz4", "zstd", "gzip"]);
    expect(row("Compression").getByText("tank").className).toContain("font-mono");
    expect(row("Compression").getByText(/Inherited from/)).toBeTruthy();
    expect(textbox("Quota").value).toBe("4");
    expect(select("Quota unit").value).toBe("TB");
    expect(row("Quota").getByText("Set here")).toBeTruthy();
    expect(box("Reservation", "None").checked).toBe(true);
    expect(textbox("Reservation").disabled).toBe(true);
    expect(row("Reservation").getByText("Default")).toBeTruthy();
    expect(textbox("Mountpoint").value).toBe("/mnt/tank/backups");
    expect(row("Mountpoint").getByText("It may be below the pool, /mnt, /media or /srv.")).toBeTruthy();
    expect(control("switch", "Read-only").checked).toBe(false);
    expect(control("switch", "Access time").checked).toBe(true);
    // Only the Quota is set here.
    expect(drawer().getAllByRole("button", { name: "Inherit" })).toHaveLength(1);
    expect(row("Quota").getByRole("button", { name: "Inherit" })).toBeTruthy();
    expect(save().disabled).toBe(true);
  });

  it("shows the properties of a Pool open read-only, with every control and Save changes disabled", async () => {
    await openDrawer({}, "tank/backups", { ...imported, readOnly: { otherDiskFound: false } });

    expect(drawer().getByText("The pool is open read-only: its properties show, but can't be changed now.")).toBeTruthy();
    expect(select("Compression").value).toBe("lz4");
    expect(select("Compression").disabled).toBe(true);
    expect(textbox("Mountpoint").disabled).toBe(true);
    expect(control("switch", "Access time").disabled).toBe(true);
    expect(save().disabled).toBe(true);
  });

  it("shows loading, then the error with Try again, which loads again", async () => {
    let count = 0;
    let release: ((response: Response) => void) | undefined;
    serve(imported, datasets, {
      [`GET ${PROPERTIES_URL}`]: () => {
        count += 1;
        if (count === 1) return new Promise<Response>((resolve) => (release = resolve));
        return answer()();
      },
    });
    renderApp("/pools/p1/datasets");
    await choose("tank/backups", "Properties");

    expect(await screen.findByText("Loading properties…")).toBeTruthy();
    expect(save().disabled).toBe(true);
    release?.(refuse("busy", "The helper is busy.")());
    expect(await screen.findByText("Couldn't load the properties")).toBeTruthy();
    expect(screen.getByText("The helper is busy.")).toBeTruthy();
    fireEvent.click(button("Try again"));
    expect(await screen.findByRole("group", { name: "Compression" })).toBeTruthy();
  });

  it("reads Set here when saved for a change, sends only what changed, then closes and lists again", async () => {
    let saved: ((response: Response) => void) | undefined;
    const calls = await openDrawer({
      [`POST ${PROPERTIES_URL}`]: () => new Promise<Response>((resolve) => (saved = resolve)),
    });

    fireEvent.change(select("Compression"), { target: { value: "zstd" } });
    expect(row("Compression").getByText("Set here when saved")).toBeTruthy();
    expect(save().disabled).toBe(false);
    fireEvent.change(textbox("Quota"), { target: { value: "2" } });
    fireEvent.change(textbox("Quota"), { target: { value: "4" } });
    // Back to the saved value: not a change.
    expect(row("Quota").getByText("Set here")).toBeTruthy();
    fireEvent.click(box("Reservation", "None"));
    fireEvent.change(textbox("Reservation"), { target: { value: "500" } });
    fireEvent.click(control("switch", "Access time"));
    const listed = calls.filter((call) => call.url === "/api/pools/p1/datasets").length;
    fireEvent.click(save());

    await waitFor(() =>
      expect(bodyOf(calls, PROPERTIES_URL)).toEqual({
        dataset: "tank/backups",
        changes: { compression: "zstd", reservationBytes: 500_000_000_000, accessTime: false },
      }),
    );
    // Saving: the button busy, Cancel held.
    expect(save().getAttribute("aria-busy")).toBe("true");
    expect(button("Cancel").disabled).toBe(true);
    saved?.(answer()());
    expect(await screen.findByText("Properties of tank/backups saved")).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Properties" })).toBeNull();
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/pools/p1/datasets").length).toBeGreaterThan(listed));
  });

  it("says what a typed size or path can't be, and holds Save", async () => {
    await openDrawer();

    fireEvent.click(box("Reservation", "None"));
    expect(row("Reservation").getByText("Enter a size above 0, or tick None.")).toBeTruthy();
    expect(save().disabled).toBe(true);
    fireEvent.change(textbox("Mountpoint"), { target: { value: "srv/backups" } });
    expect(row("Mountpoint").getByText("Enter a full path below /, such as /mnt/photos.")).toBeTruthy();
  });

  it("inherits a value set here: the row shows the parent's value until saved, and sends inherit", async () => {
    const properties = makeProperties();
    const calls = await openDrawer({
      [`GET ${PROPERTIES_URL}`]: answer({
        ...properties,
        properties: {
          ...properties.properties,
          mountpoint: reading<string | null>("/srv/backups", "local", null, "/mnt/tank/backups"),
        },
      }),
      [`POST ${PROPERTIES_URL}`]: answer(),
    });

    expect(textbox("Mountpoint").value).toBe("/srv/backups");
    fireEvent.click(row("Mountpoint").getByRole("button", { name: "Inherit" }));
    expect(textbox("Mountpoint").value).toBe("/mnt/tank/backups");
    expect(row("Mountpoint").getByText(/Inherited from/)).toBeTruthy();
    expect(row("Mountpoint").queryByRole("button", { name: "Inherit" })).toBeNull();
    // Typing again undoes the inherit.
    fireEvent.change(textbox("Mountpoint"), { target: { value: "/srv/archive" } });
    expect(row("Mountpoint").getByText("Set here when saved")).toBeTruthy();
    fireEvent.click(row("Mountpoint").getByRole("button", { name: "Inherit" }));
    // A quota can't be inherited: Inherit sets none, the default.
    fireEvent.click(row("Quota").getByRole("button", { name: "Inherit" }));
    expect(box("Quota", "None").checked).toBe(true);
    expect(row("Quota").getByText("Default")).toBeTruthy();
    fireEvent.click(save());

    await waitFor(() =>
      expect(bodyOf(calls, PROPERTIES_URL)).toEqual({
        dataset: "tank/backups",
        changes: { quotaBytes: "inherit", mountpoint: "inherit" },
      }),
    );
  });

  it("warns that the jobs copying into it keep their folder on a new mountpoint, and fail while read-only", async () => {
    await openDrawer({
      [`GET ${PROPERTIES_URL}`]: answer(makeProperties({ jobsCopyingInto: [{ id: "j1", name: "Photos" }] })),
    });

    expect(drawer().queryByText("A sync job copies into this dataset")).toBeNull();
    fireEvent.change(textbox("Mountpoint"), { target: { value: "/srv/backups" } });
    expect(drawer().getByText(/Photos keeps its folder, so the next run of it copies into a new folder/)).toBeTruthy();
    fireEvent.change(textbox("Mountpoint"), { target: { value: "/mnt/tank/backups" } });
    expect(drawer().queryByText(/keeps its folder/)).toBeNull();

    fireEvent.click(control("switch", "Read-only"));
    expect(drawer().getByText("Runs of Photos will fail while it is read-only.")).toBeTruthy();
    fireEvent.click(control("switch", "Read-only"));
    expect(drawer().queryByText(/will fail/)).toBeNull();
  });

  it("warns that the jobs follow the root dataset to its new mountpoint", async () => {
    await openDrawer({ [`GET ${PROPERTIES_URL}`]: answer(makeProperties({ jobsCopyingInto: [{ id: "j1", name: "Photos" }] })) }, "tank");

    fireEvent.change(textbox("Mountpoint"), { target: { value: "/srv/tank" } });
    expect(
      drawer().getByText(/Photos keeps its folder inside the pool, so the next run of it copies into it at the new mountpoint/),
    ).toBeTruthy();
    expect(drawer().queryByText(/new folder at the old path/)).toBeNull();
  });

  it("keeps the root dataset mounted: its Not mounted box is disabled, with the reason", async () => {
    await openDrawer({}, "tank");

    expect(box("Mountpoint", "Not mounted").disabled).toBe(true);
    expect(row("Mountpoint").getByText("The pool's root dataset stays mounted.")).toBeTruthy();
  });

  it("shows a property refused on its field, and other refusals in an alert", async () => {
    let count = 0;
    await openDrawer({
      [`POST ${PROPERTIES_URL}`]: () => {
        count += 1;
        return count === 1 ? refuseProperty("zfs-failed", "compression", "cannot set property: invalid value")() : refuse("run-active")();
      },
    });

    fireEvent.change(select("Compression"), { target: { value: "gzip" } });
    fireEvent.click(save());
    expect(await row("Compression").findByText("cannot set property: invalid value")).toBeTruthy();
    expect(select("Compression").getAttribute("aria-invalid")).toBe("true");
    expect(drawer().queryByRole("alert")).toBeNull();

    fireEvent.click(save());
    const alert = within(await drawer().findByRole("alert"));
    expect(alert.getByText("Couldn't save the properties")).toBeTruthy();
    expect(alert.getByText("A run is copying to this pool. Try again when it ends.")).toBeTruthy();
    expect(row("Compression").queryByText("cannot set property: invalid value")).toBeNull();
  });

  it("says a refused mountpoint as people read it", async () => {
    await openDrawer({ [`POST ${PROPERTIES_URL}`]: refuseProperty("mountpoint-not-allowed", "mountpoint") });

    fireEvent.change(textbox("Mountpoint"), { target: { value: "/etc/backups" } });
    fireEvent.click(save());
    expect(
      await row("Mountpoint").findByText("This mountpoint isn't allowed. It may be below the pool, /mnt, /media or /srv."),
    ).toBeTruthy();
  });

  it("asks to end browsing on browse-open, and sends again with endBrowsing", async () => {
    let count = 0;
    const calls = await openDrawer({
      [`POST ${PROPERTIES_URL}`]: () => {
        count += 1;
        return count === 1 ? refuse("browse-open")() : answer()();
      },
    });

    fireEvent.change(textbox("Mountpoint"), { target: { value: "/srv/backups" } });
    fireEvent.click(save());
    const ask = within(await screen.findByRole("dialog", { name: "End browsing and save?" }));
    fireEvent.click(ask.getByRole("button", { name: "End browsing and save" }));

    await waitFor(() =>
      expect(bodyOf(calls, PROPERTIES_URL)).toEqual({
        dataset: "tank/backups",
        changes: { mountpoint: "/srv/backups" },
        endBrowsing: true,
      }),
    );
    expect(await screen.findByText("Properties of tank/backups saved")).toBeTruthy();
  });

  it("asks first while the Pool is known to be browsed and the mountpoint changes", async () => {
    const calls = await openDrawer({ [`POST ${PROPERTIES_URL}`]: answer() }, "tank/backups", browsed);

    fireEvent.change(textbox("Mountpoint"), { target: { value: "/srv/backups" } });
    fireEvent.click(save());
    await screen.findByRole("dialog", { name: "End browsing and save?" });
    expect(posts(calls, PROPERTIES_URL)).toHaveLength(0);
  });

  it("discards the changes on Cancel", async () => {
    const calls = await openDrawer();

    fireEvent.change(select("Compression"), { target: { value: "zstd" } });
    fireEvent.click(button("Cancel"));
    expect(screen.queryByRole("dialog", { name: "Properties" })).toBeNull();
    expect(posts(calls, PROPERTIES_URL)).toHaveLength(0);
  });

  it("shows a Zvol's compression and read-only only, keeping a value outside the host's list", async () => {
    mockApi({
      [`GET ${PROPERTIES_URL}`]: answer({
        type: "zvol",
        properties: { compression: reading("gzip-9", "local", null, "lz4"), readOnly: reading(false, "default") },
        compressionAlgorithms: ["lz4", "zstd"],
        jobsCopyingInto: [],
      }),
    });
    render(
      createElement(
        QueryClientProvider,
        { client: createQueryClient() },
        createElement(PropertiesDrawer, {
          poolId: "p1",
          dataset: "tank/pve/vm-101-disk-0",
          browsing: false,
          onSaved: vi.fn<() => void>(),
          onClose: vi.fn<() => void>(),
        }),
      ),
    );

    await screen.findByRole("group", { name: "Compression" });
    expect(drawer().getAllByRole("group")).toHaveLength(2);
    expect(drawer().getByRole("group", { name: "Read-only" })).toBeTruthy();
    expect(select("Compression").value).toBe("gzip-9");
    expect(Array.from(select("Compression").options, (option) => option.value)).toEqual(["off", "lz4", "zstd", "gzip-9"]);
  });
});
