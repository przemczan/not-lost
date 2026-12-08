import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, renderApp } from "../../test/index.ts";
import { bodyOf, button, imported, noContent, posts, refuse, serve, failed, withZvols, ZVOLS_URL } from "./test-helpers.ts";

async function openDialog() {
  fireEvent.click(await screen.findByRole("button", { name: "New zvol" }));
  return within(await screen.findByRole("dialog", { name: "New zvol" }));
}

const typeName = (text: string) => fireEvent.change(screen.getByRole("textbox", { name: /^Name/ }), { target: { value: text } });
const typeSize = (amount: string, unit = "GB") => {
  fireEvent.change(screen.getByRole("textbox", { name: "Size" }), { target: { value: amount } });
  fireEvent.change(screen.getByRole("combobox", { name: "Size unit" }), { target: { value: unit } });
};

describe("New zvol", () => {
  beforeEach(installEventSource);

  it("checks the name as typed, rounds the size down to a whole MiB and creates it thin", async () => {
    const calls = serve(imported, withZvols, { [`POST ${ZVOLS_URL}`]: noContent });
    renderApp("/pools/p1/zvols");
    const dialog = await openDialog();

    expect(dialog.getByRole("combobox", { name: "Inside" }).textContent).toContain("tank");
    expect(dialog.getByText("Space is used only as data is written, so the pool can run out of space under it.")).toBeTruthy();
    typeName("vm-102-disk-0");
    expect(dialog.getByText("A dataset or zvol with this name already exists.")).toBeTruthy();
    typeName("-disk");
    expect(dialog.getByText("Start the name with a letter or a digit.")).toBeTruthy();
    typeName("vm-103-disk-0");
    expect(dialog.getByText("tank/vm-103-disk-0")).toBeTruthy();
    typeSize("1.5", "TB");
    fireEvent.click(dialog.getByRole("checkbox", { name: /Thin provisioned/ }));
    fireEvent.click(button("Create"));

    // 1.5 TB is 1430511.474 MiB: rounded down to 1430511 MiB.
    await waitFor(() =>
      expect(bodyOf(calls, ZVOLS_URL)).toEqual({ name: "tank/vm-103-disk-0", sizeBytes: 1_430_511 * 1024 * 1024, sparse: true }),
    );
    expect(await screen.findByText("tank/vm-103-disk-0 created")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("refuses a size below 1 MiB without sending", async () => {
    const calls = serve(imported, withZvols, { [`POST ${ZVOLS_URL}`]: noContent });
    renderApp("/pools/p1/zvols");
    const dialog = await openDialog();

    typeName("tiny");
    fireEvent.click(button("Create"));
    expect(dialog.getByText("Enter a size above 0.")).toBeTruthy();
    typeSize("0.0005");
    expect(dialog.getByText("A zvol is at least 1 MiB.")).toBeTruthy();
    fireEvent.click(button("Create"));
    expect(posts(calls, ZVOLS_URL)).toHaveLength(0);
  });

  it("shows a name the server says is taken on the field", async () => {
    serve(imported, withZvols, { [`POST ${ZVOLS_URL}`]: refuse("name-taken") });
    renderApp("/pools/p1/zvols");
    const dialog = await openDialog();

    typeName("vm-103-disk-0");
    typeSize("10");
    fireEvent.click(button("Create"));
    expect(await dialog.findByText("A dataset or zvol with this name already exists.")).toBeTruthy();
    expect(dialog.queryByRole("alert")).toBeNull();
  });

  it("shows the host's message when it fails, such as out of space", async () => {
    serve(imported, withZvols, { [`POST ${ZVOLS_URL}`]: failed("cannot create 'tank/vm-103-disk-0': out of space") });
    renderApp("/pools/p1/zvols");
    const dialog = await openDialog();

    typeName("vm-103-disk-0");
    typeSize("10");
    fireEvent.click(button("Create"));
    const alert = within(await dialog.findByRole("alert"));
    expect(alert.getByText("Couldn't create the zvol")).toBeTruthy();
    expect(alert.getByText("cannot create 'tank/vm-103-disk-0': out of space")).toBeTruthy();
  });
});
