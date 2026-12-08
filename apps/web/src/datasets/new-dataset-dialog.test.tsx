import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, renderApp } from "../../test/index.ts";
import { bodyOf, button, choose, datasets, imported, noContent, refuse, serve } from "./test-helpers.ts";

const name = () => screen.getByRole<HTMLInputElement>("textbox", { name: /Name/ });
const typeName = (text: string) => fireEvent.change(name(), { target: { value: text } });

describe("New dataset", () => {
  beforeEach(installEventSource);

  it("goes inside the row's dataset, checks the name as typed and shows the full name", async () => {
    const calls = serve(imported, datasets, { "POST /api/pools/p1/datasets": noContent });
    renderApp("/pools/p1/datasets");
    await choose("tank/backups", "New dataset inside");

    const dialog = within(await screen.findByRole("dialog", { name: "New dataset" }));
    expect(dialog.getByRole("combobox", { name: "Inside" }).textContent).toContain("backups");
    for (const [text, error] of [
      ["-music", "Start the name with a letter or a digit."],
      ["mu sic", "Use letters, digits and _ . : - only."],
      ["a/b", "A name can't hold /."],
      ["photos", "A dataset or zvol with this name already exists."],
    ] as const) {
      typeName(text);
      expect(dialog.getByText(error)).toBeTruthy();
    }
    typeName("music");
    expect(dialog.getByText("tank/backups/music")).toBeTruthy();
    fireEvent.click(button("Create"));

    await waitFor(() => expect(bodyOf(calls, "/api/pools/p1/datasets")).toEqual({ name: "tank/backups/music" }));
    expect(await screen.findByText("tank/backups/music created")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts in the root dataset from the card's header, and says the server's refusal", async () => {
    serve(imported, datasets, { "POST /api/pools/p1/datasets": refuse("run-active") });
    renderApp("/pools/p1/datasets");
    fireEvent.click(await screen.findByRole("button", { name: "New dataset" }));

    const dialog = within(await screen.findByRole("dialog", { name: "New dataset" }));
    expect(dialog.getByRole("combobox", { name: "Inside" }).textContent).toContain("tank");
    typeName("music");
    fireEvent.click(button("Create"));
    expect(await dialog.findByText("A run is copying to this pool. Try again when it ends.")).toBeTruthy();
  });

  it("shows a name the server says is taken on the field", async () => {
    serve(imported, datasets, { "POST /api/pools/p1/datasets": refuse("name-taken") });
    renderApp("/pools/p1/datasets");
    fireEvent.click(await screen.findByRole("button", { name: "New dataset" }));
    await screen.findByRole("dialog", { name: "New dataset" });

    typeName("music");
    fireEvent.click(button("Create"));
    expect(await screen.findByText("A dataset or zvol with this name already exists.")).toBeTruthy();
  });
});
