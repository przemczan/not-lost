import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, renderApp } from "../../test/index.ts";
import { bodyOf, browsed, button, choose, datasets, imported, noContent, posts, refuse, serve } from "./test-helpers.ts";

const newName = () => screen.getByRole<HTMLInputElement>("textbox", { name: /New name/ });

describe("Rename dataset", () => {
  beforeEach(installEventSource);

  it("renames to a full name below the Pool, and warns of the sync jobs copying into it", async () => {
    const calls = serve(imported, datasets, { "POST /api/pools/p1/datasets/rename": noContent });
    renderApp("/pools/p1/datasets");
    await choose("tank/pve", "Rename");

    const dialog = within(await screen.findByRole("dialog", { name: /Rename dataset/ }));
    expect(dialog.getByText("Its datasets, zvols and snapshots move with it.")).toBeTruthy();
    expect(dialog.getByText("2 sync jobs copy into this dataset")).toBeTruthy();
    expect(dialog.getByText(/VMs and Mail each keep their folder, so the next run of each copies into a new folder/)).toBeTruthy();
    expect(newName().value).toBe("pve");

    fireEvent.change(newName(), { target: { value: "pve/inner" } });
    expect(dialog.getByText("A dataset can't move inside itself.")).toBeTruthy();
    fireEvent.change(newName(), { target: { value: "nowhere/pve" } });
    expect(dialog.getByText("There is no dataset nowhere to move it into.")).toBeTruthy();
    fireEvent.change(newName(), { target: { value: "backups/pve" } });
    fireEvent.click(button("Rename"));

    await waitFor(() =>
      expect(bodyOf(calls, "/api/pools/p1/datasets/rename")).toEqual({ dataset: "tank/pve", newName: "tank/backups/pve" }),
    );
    expect(await screen.findByText("tank/pve renamed to tank/backups/pve")).toBeTruthy();
  });

  it("asks to end browsing on browse-open, and sends again with endBrowsing", async () => {
    let count = 0;
    const calls = serve(imported, datasets, {
      "POST /api/pools/p1/datasets/rename": () => {
        count += 1;
        return count === 1 ? refuse("browse-open")() : noContent();
      },
    });
    renderApp("/pools/p1/datasets");
    await choose("tank/backups", "Rename");
    await screen.findByRole("dialog", { name: /Rename dataset/ });

    fireEvent.change(newName(), { target: { value: "archive" } });
    fireEvent.click(button("Rename"));
    const ask = within(await screen.findByRole("dialog", { name: "End browsing and rename?" }));
    expect(ask.getByText("Someone is browsing this pool's files. Ending the session closes it and renames the dataset.")).toBeTruthy();
    fireEvent.click(ask.getByRole("button", { name: "End browsing and rename" }));

    await waitFor(() =>
      expect(bodyOf(calls, "/api/pools/p1/datasets/rename")).toEqual({
        dataset: "tank/backups",
        newName: "tank/archive",
        endBrowsing: true,
      }),
    );
    expect(await screen.findByText("tank/backups renamed to tank/archive")).toBeTruthy();
  });

  it("asks first while the Pool is known to be browsed", async () => {
    const calls = serve(browsed, datasets, { "POST /api/pools/p1/datasets/rename": noContent });
    renderApp("/pools/p1/datasets");
    await choose("tank/backups", "Rename");
    await screen.findByRole("dialog", { name: /Rename dataset/ });

    fireEvent.change(newName(), { target: { value: "archive" } });
    fireEvent.click(button("Rename"));
    await screen.findByRole("dialog", { name: "End browsing and rename?" });
    expect(posts(calls, "/api/pools/p1/datasets/rename")).toHaveLength(0);
    fireEvent.click(button("End browsing and rename"));
    await waitFor(() => expect(bodyOf(calls, "/api/pools/p1/datasets/rename")).toMatchObject({ endBrowsing: true }));
  });

  it("says a run is copying to the Pool", async () => {
    serve(imported, datasets, { "POST /api/pools/p1/datasets/rename": refuse("busy") });
    renderApp("/pools/p1/datasets");
    await choose("tank/backups", "Rename");
    await screen.findByRole("dialog", { name: /Rename dataset/ });

    fireEvent.change(newName(), { target: { value: "archive" } });
    fireEvent.click(button("Rename"));
    expect(await screen.findByText("A run is copying to this pool. Try again when it ends.")).toBeTruthy();
  });
});
