import type { IssuedConfirmation, PoolDetail } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, makePoolDetail, mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { bodyOf, browsed, button, choose, datasets, imported, noContent, openMenu, posts, refuse, serve, table } from "./test-helpers.ts";

function rowAt(rows: readonly HTMLElement[], index: number): HTMLElement {
  const row = rows[index];
  if (row === undefined) throw new Error(`No row ${index}.`);
  return row;
}

describe("Pool › Datasets", () => {
  beforeEach(installEventSource);

  it("lists the filesystems as a tree: the root by the Pool's name with its badge, the rest indented", async () => {
    serve();
    renderApp("/pools/p1/datasets");

    const rows = (await table()).getAllByRole("row").slice(1);
    // Each name's text, then its tooltip's full name.
    expect(rows.map((row) => row.querySelector("td")?.textContent)).toEqual([
      "tankRoot dataset",
      "backupstank/backups",
      "backups/photostank/backups/photos",
      "pvetank/pve",
    ]);
    const root = within(rowAt(rows, 0));
    expect(root.getByText("Root dataset")).toBeTruthy();
    expect(root.getByText("7.9 TB")).toBeTruthy();
    expect(root.getByText("2.7 TB")).toBeTruthy();
    expect(root.getByText("/mnt/tank")).toBeTruthy();
    // One step of indent per level, the last part in full weight and the full name in a tooltip.
    const photos = within(rowAt(rows, 2));
    expect(photos.getByText("photos").tagName).toBe("STRONG");
    expect(photos.getByRole("tooltip", { hidden: true }).textContent).toBe("tank/backups/photos");
    expect(rows[2]?.querySelectorAll("[data-indent]")).toHaveLength(2);
    expect(within(rowAt(rows, 3)).getByText("Not mounted")).toBeTruthy();
    // Quota: an em dash for none; Compression as the host names it.
    const headers = (await table()).getAllByRole("columnheader").map((header) => header.textContent);
    expect(headers).toEqual(["Name", "Used", "Available", "Quota", "Mountpoint", "Compression", ""]);
    const cells = (index: number) => Array.from(rowAt(rows, index).querySelectorAll("td"), (cell) => cell.textContent);
    expect(cells(0).slice(1, 6)).toEqual(["7.9 TB", "2.7 TB", "—", "/mnt/tank", "lz4"]);
    expect(cells(1)[3]).toBe("4.0 TB");
    expect(screen.queryByText("vm-101-disk-0")).toBeNull();

    const tabs = within(screen.getByRole("navigation", { name: "Pool sections" }));
    expect(tabs.getByRole("link", { name: "Datasets" }).getAttribute("aria-current")).toBe("page");
  });

  it("gives the root dataset Properties and New dataset inside only, and the others Rename and Destroy too", async () => {
    serve();
    renderApp("/pools/p1/datasets");

    expect((await openMenu("tank")).map((item) => item.textContent)).toEqual(["Properties", "New dataset inside"]);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect((await openMenu("tank/backups")).map((item) => item.textContent)).toContain("Rename");
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Properties",
      "New dataset inside",
      "Rename",
      "Destroy",
    ]);
  });

  it("disables New dataset and every change in the menus while the Pool is open read-only, saying why", async () => {
    serve(makePoolDetail({ state: "imported", readOnly: { otherDiskFound: false } }));
    renderApp("/pools/p1/datasets");

    const create = await screen.findByRole<HTMLButtonElement>("button", { name: "New dataset" });
    expect(create.disabled).toBe(true);
    expect(screen.getAllByRole("tooltip", { hidden: true }).map((tip) => tip.textContent)).toContain("The pool is open read-only");
    const items = await openMenu("tank/backups");
    expect(within(screen.getByRole("menu")).getByText("The pool is open read-only")).toBeTruthy();
    expect(items.map((item) => [item.textContent, item.hasAttribute("disabled")])).toEqual([
      ["Properties", false],
      ["New dataset inside", true],
      ["Rename", true],
      ["Destroy", true],
    ]);
  });

  it("says when the Pool has only its root dataset", async () => {
    serve(imported, datasets.slice(0, 1));
    renderApp("/pools/p1/datasets");

    expect(await screen.findByText("No datasets in", { exact: false })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "New dataset" })).toHaveLength(2);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("asks to wake a Pool that isn't imported, and wakes it", async () => {
    const calls = serve(makePoolDetail(), datasets, { "POST /api/pools/p1/wake": () => new Response(null, { status: 202 }) });
    renderApp("/pools/p1/datasets");

    expect(await screen.findByText("Wake the pool to list its datasets")).toBeTruthy();
    expect(calls.some((call) => call.url === "/api/pools/p1/datasets")).toBe(false);
    // The header's Wake pool, then the card's.
    const [, wake] = screen.getAllByRole("button", { name: "Wake pool" });
    if (wake === undefined) throw new Error("No Wake pool in the card.");
    fireEvent.click(wake);
    await waitFor(() => expect(posts(calls, "/api/pools/p1/wake")).toHaveLength(1));
  });

  it("shows the error and loads again", async () => {
    mockApi({
      "GET /api/session": signedIn,
      "GET /api/notices/summary": noUnseen,
      "GET /api/pools/p1": () => Response.json(imported),
      "GET /api/pools/p1/datasets": () => Response.json({ code: "busy", message: "The helper is busy." }, { status: 409 }),
    });
    renderApp("/pools/p1/datasets");

    const alert = within(await screen.findByRole("alert"));
    expect(alert.getByText("Couldn't load the datasets")).toBeTruthy();
    expect(alert.getByText("The helper is busy.")).toBeTruthy();
  });
});

function confirmation(index: number): IssuedConfirmation {
  return {
    confirmationId: `00000000-0000-4000-8000-00000000000${index}`,
    phrase: "tank/pve",
    preview: {
      operation: "dataset.destroy",
      dataset: "tank/pve",
      goes: { datasets: ["tank/pve"], zvols: ["tank/pve/vm-101-disk-0"], snapshots: [] },
      reclaimBytes: 412_000_000_000,
    },
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  };
}

const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: /to confirm/ });

function serveDestroy(pool: PoolDetail, destroy: () => Response) {
  let issued = 0;
  return serve(pool, datasets, {
    "POST /api/confirmations": () => {
      issued += 1;
      return Response.json(confirmation(issued));
    },
    "POST /api/pools/p1/datasets/destroy": destroy,
  });
}

async function typeAndDestroy() {
  await screen.findByText("Space freed");
  fireEvent.change(field(), { target: { value: "tank/pve" } });
  fireEvent.click(button("Destroy dataset"));
}

describe("Destroy dataset", () => {
  beforeEach(installEventSource);

  it("confirms by the full name, with the sync jobs warning, and says what went", async () => {
    const calls = serveDestroy(imported, noContent);
    renderApp("/pools/p1/datasets");
    await choose("tank/pve", "Destroy");

    const dialog = within(await screen.findByRole("dialog", { name: "Destroy dataset tank/pve?" }));
    expect(dialog.getByText("2 sync jobs copy into this dataset")).toBeTruthy();
    await typeAndDestroy();

    await waitFor(() =>
      expect(bodyOf(calls, "/api/pools/p1/datasets/destroy")).toEqual({
        dataset: "tank/pve",
        confirmation: { id: confirmation(1).confirmationId, typed: "tank/pve" },
      }),
    );
    expect(await screen.findByText("tank/pve and 1 more destroyed, 412 GB freed")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("on browse-open asks to end browsing, then confirms again with a fresh preview", async () => {
    let count = 0;
    const calls = serveDestroy(imported, () => {
      count += 1;
      return count === 1 ? refuse("browse-open")() : noContent();
    });
    renderApp("/pools/p1/datasets");
    await choose("tank/pve", "Destroy");
    await typeAndDestroy();

    const ask = within(await screen.findByRole("dialog", { name: "End browsing and destroy?" }));
    fireEvent.click(ask.getByRole("button", { name: "End browsing and destroy" }));
    await screen.findByRole("dialog", { name: "Destroy dataset tank/pve?" });
    await typeAndDestroy();

    await waitFor(() =>
      expect(bodyOf(calls, "/api/pools/p1/datasets/destroy")).toEqual({
        dataset: "tank/pve",
        confirmation: { id: confirmation(2).confirmationId, typed: "tank/pve" },
        endBrowsing: true,
      }),
    );
    expect(await screen.findByText("tank/pve and 1 more destroyed, 412 GB freed")).toBeTruthy();
  });

  it("asks to end browsing before the confirmation while the Pool is known to be browsed", async () => {
    const calls = serveDestroy(browsed, noContent);
    renderApp("/pools/p1/datasets");
    await choose("tank/pve", "Destroy");

    fireEvent.click(await screen.findByRole("button", { name: "End browsing and destroy" }));
    await typeAndDestroy();
    await waitFor(() => expect(bodyOf(calls, "/api/pools/p1/datasets/destroy")).toMatchObject({ endBrowsing: true }));
    expect(posts(calls, "/api/confirmations")).toHaveLength(1);
  });

  it("says a run is copying to the Pool when it refuses the destroy", async () => {
    serveDestroy(imported, refuse("run-active"));
    renderApp("/pools/p1/datasets");
    await choose("tank/pve", "Destroy");
    await typeAndDestroy();

    const alert = within(await screen.findByRole("alert"));
    expect(alert.getByText("A run is copying to this pool. Try again when it ends.")).toBeTruthy();
    expect(alert.queryByText("The audit log has the entry.")).toBeNull();
  });
});
