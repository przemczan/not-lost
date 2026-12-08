import type { IssuedConfirmation } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, makePoolDetail, mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import {
  bodyOf,
  browsed,
  button,
  choose,
  imported,
  noContent,
  openMenu,
  posts,
  refuse,
  serve,
  DESTROY_URL,
  withZvols,
  zvolTable,
  filesystems,
} from "./test-helpers.ts";

const ZVOL = "tank/vm-102-disk-0";

describe("Pool › Zvols", () => {
  beforeEach(installEventSource);

  it("lists the zvols by their path below the Pool, with size, used, Thin, compression and read-only", async () => {
    serve(imported, withZvols);
    renderApp("/pools/p1/zvols");

    const table = await zvolTable();
    expect(table.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Name",
      "Size",
      "Used",
      "Thin",
      "Compression",
      "Read-only",
      "",
    ]);
    const rows = table.getAllByRole("row").slice(1);
    const cells = rows.map((row) => Array.from(row.querySelectorAll("td"), (cell) => cell.textContent).slice(0, 6));
    // Each name's text, then its tooltip's full name.
    expect(cells).toEqual([
      ["pve/vm-101-disk-0tank/pve/vm-101-disk-0", "34.4 GB", "12.0 GB", "", "Off", "No"],
      ["vm-102-disk-0tank/vm-102-disk-0", "107 GB", "1.5 GB", "Thin", "zstd", "Yes"],
    ]);
    expect(table.getByText("vm-102-disk-0").tagName).toBe("STRONG");
    expect(screen.queryByText("backups")).toBeNull();

    const tabs = within(screen.getByRole("navigation", { name: "Pool sections" }));
    expect(tabs.getByRole("link", { name: "Zvols" }).getAttribute("aria-current")).toBe("page");
    expect((await openMenu(ZVOL)).map((item) => item.textContent)).toEqual(["Properties", "Resize", "Rename", "Destroy"]);
  });

  it("disables New zvol and every change in the menus while the Pool is open read-only, saying why", async () => {
    serve(makePoolDetail({ state: "imported", readOnly: { otherDiskFound: false } }), withZvols);
    renderApp("/pools/p1/zvols");

    const create = await screen.findByRole<HTMLButtonElement>("button", { name: "New zvol" });
    expect(create.disabled).toBe(true);
    expect(screen.getAllByRole("tooltip", { hidden: true }).map((tip) => tip.textContent)).toContain("The pool is open read-only");
    const items = await openMenu(ZVOL);
    expect(within(screen.getByRole("menu")).getByText("The pool is open read-only")).toBeTruthy();
    expect(items.map((item) => [item.textContent, item.hasAttribute("disabled")])).toEqual([
      ["Properties", false],
      ["Resize", true],
      ["Rename", true],
      ["Destroy", true],
    ]);
  });

  it("says when the Pool has no zvols, with New zvol", async () => {
    serve(imported, filesystems);
    renderApp("/pools/p1/zvols");

    expect(await screen.findByText("No zvols in", { exact: false })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "New zvol" })).toHaveLength(2);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("asks to wake a Pool that isn't imported", async () => {
    const calls = serve(makePoolDetail(), withZvols, { "POST /api/pools/p1/wake": () => new Response(null, { status: 202 }) });
    renderApp("/pools/p1/zvols");

    expect(await screen.findByText("Wake the pool to list its zvols")).toBeTruthy();
    expect(calls.some((call) => call.url === "/api/pools/p1/datasets")).toBe(false);
    const [, wake] = screen.getAllByRole("button", { name: "Wake pool" });
    if (wake === undefined) throw new Error("No Wake pool in the card.");
    fireEvent.click(wake);
    await waitFor(() => expect(posts(calls, "/api/pools/p1/wake")).toHaveLength(1));
  });

  it("shows the error", async () => {
    mockApi({
      "GET /api/session": signedIn,
      "GET /api/notices/summary": noUnseen,
      "GET /api/pools/p1": () => Response.json(imported),
      "GET /api/pools/p1/datasets": () => Response.json({ code: "busy", message: "The helper is busy." }, { status: 409 }),
    });
    renderApp("/pools/p1/zvols");

    const alert = within(await screen.findByRole("alert"));
    expect(alert.getByText("Couldn't load the zvols")).toBeTruthy();
    expect(alert.getByText("The helper is busy.")).toBeTruthy();
  });
});

function confirmation(index: number): IssuedConfirmation {
  return {
    confirmationId: `00000000-0000-4000-8000-00000000000${index}`,
    phrase: ZVOL,
    preview: { operation: "zvol.destroy", zvol: ZVOL, snapshots: [`${ZVOL}@a`, `${ZVOL}@b`], reclaimBytes: 1_500_000_000 },
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  };
}

const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: /to confirm/ });

function serveDestroy(destroy: () => Response, pool = imported) {
  let issued = 0;
  return serve(pool, withZvols, {
    "POST /api/confirmations": () => {
      issued += 1;
      return Response.json(confirmation(issued));
    },
    [`POST ${DESTROY_URL}`]: destroy,
  });
}

async function typeAndDestroy() {
  await screen.findByText("Space freed");
  fireEvent.change(field(), { target: { value: ZVOL } });
  fireEvent.click(button("Destroy zvol"));
}

describe("Destroy zvol", () => {
  beforeEach(installEventSource);

  it("confirms by the full name, previews its snapshots and the space freed, and says what went", async () => {
    const calls = serveDestroy(noContent);
    renderApp("/pools/p1/zvols");
    await choose(ZVOL, "Destroy");

    const dialog = within(await screen.findByRole("dialog", { name: `Destroy zvol ${ZVOL}?` }));
    expect(await dialog.findByText("Space freed")).toBeTruthy();
    const snapshots = within(dialog.getByRole("region", { name: "Snapshots" }));
    expect(snapshots.getByText(`${ZVOL}@a`)).toBeTruthy();
    expect(dialog.getByText("1.5 GB")).toBeTruthy();
    expect(bodyOf(calls, "/api/confirmations")).toEqual({ operation: "zvol.destroy", target: ZVOL });
    await typeAndDestroy();

    await waitFor(() =>
      expect(bodyOf(calls, DESTROY_URL)).toEqual({ zvol: ZVOL, confirmation: { id: confirmation(1).confirmationId, typed: ZVOL } }),
    );
    expect(await screen.findByText(`${ZVOL} destroyed, 1.5 GB freed`)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says the zvol has holders when the host refuses it as in use", async () => {
    serveDestroy(refuse("target-in-use", "Held by dm-0."));
    renderApp("/pools/p1/zvols");
    await choose(ZVOL, "Destroy");
    await typeAndDestroy();

    expect(await screen.findByText(`${ZVOL} is in use: it has holders. Held by dm-0.`)).toBeTruthy();
    expect(
      within(screen.getByRole("dialog", { name: `Destroy zvol ${ZVOL}?` })).getAllByRole("button", { name: "Close" }),
    ).not.toHaveLength(0);
  });

  it("asks to end browsing first while the Pool is browsed", async () => {
    const calls = serveDestroy(noContent, browsed);
    renderApp("/pools/p1/zvols");
    await choose(ZVOL, "Destroy");

    fireEvent.click(await screen.findByRole("button", { name: "End browsing and destroy" }));
    await typeAndDestroy();
    await waitFor(() => expect(bodyOf(calls, DESTROY_URL)).toMatchObject({ endBrowsing: true }));
  });
});

describe("Rename zvol", () => {
  beforeEach(installEventSource);

  it("uses the zvol's wording, warns that its device path changes, and renames", async () => {
    const calls = serve(imported, withZvols, { "POST /api/pools/p1/datasets/rename": noContent });
    renderApp("/pools/p1/zvols");
    await choose(ZVOL, "Rename");

    const dialog = within(await screen.findByRole("dialog", { name: `Rename zvol ${ZVOL}` }));
    expect(dialog.getByText("Its snapshots move with it.")).toBeTruthy();
    expect(dialog.getByText("Its device path changes")).toBeTruthy();
    const newName = dialog.getByRole<HTMLInputElement>("textbox", { name: /New name/ });
    fireEvent.change(newName, { target: { value: "pve/vm-102-disk-0" } });
    expect(dialog.getByText("/dev/zvol/tank/pve/vm-102-disk-0")).toBeTruthy();
    fireEvent.click(button("Rename"));

    await waitFor(() =>
      expect(bodyOf(calls, "/api/pools/p1/datasets/rename")).toEqual({ dataset: ZVOL, newName: "tank/pve/vm-102-disk-0" }),
    );
    expect(await screen.findByText(`${ZVOL} renamed to tank/pve/vm-102-disk-0`)).toBeTruthy();
  });
});
