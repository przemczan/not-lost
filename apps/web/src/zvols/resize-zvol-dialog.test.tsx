import type { IssuedConfirmation } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, renderApp } from "../../test/index.ts";
import {
  bodyOf,
  browsed,
  button,
  choose,
  imported,
  noContent,
  posts,
  refuse,
  serve,
  type Answers,
  failed,
  GIB,
  RESIZE_URL,
  withZvols,
} from "./test-helpers.ts";

const ZVOL = "tank/pve/vm-101-disk-0";
const MIB = 1024 * 1024;
/** 20 GB rounded down to a whole MiB. */
const SHRUNK = 19_073 * MIB;

function confirmation(index: number): IssuedConfirmation {
  return {
    confirmationId: `00000000-0000-4000-8000-00000000000${index}`,
    phrase: ZVOL,
    preview: { operation: "zvol.resize", zvol: ZVOL, sizeBytesNow: 32 * GIB, sizeBytesAfter: SHRUNK, bytesLost: 32 * GIB - SHRUNK },
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  };
}

function serveResize(resize: () => Response, pool = imported, extra: Answers = {}) {
  let issued = 0;
  return serve(pool, withZvols, {
    "POST /api/confirmations": () => {
      issued += 1;
      return Response.json(confirmation(issued));
    },
    [`POST ${RESIZE_URL}`]: resize,
    ...extra,
  });
}

async function openResize() {
  renderApp("/pools/p1/zvols");
  await choose(ZVOL, "Resize");
  return within(await screen.findByRole("dialog", { name: `Resize zvol ${ZVOL}` }));
}

const newSize = () => screen.getByRole<HTMLInputElement>("textbox", { name: "New size" });
const typeSize = (amount: string) => fireEvent.change(newSize(), { target: { value: amount } });

describe("Resize zvol", () => {
  beforeEach(installEventSource);

  it("shows the size now, says the same size and grows with Resize, no confirmation", async () => {
    const calls = serveResize(noContent);
    const dialog = await openResize();

    expect(dialog.getByText("34.4 GB")).toBeTruthy();
    expect(newSize().value).toBe("34.36");
    expect(dialog.getByText("That's the size it has now.")).toBeTruthy();
    expect(button("Resize").disabled).toBe(true);

    typeSize("50");
    expect(dialog.queryByText("Shrinking loses the data past the new end.")).toBeNull();
    fireEvent.click(button("Resize"));

    await waitFor(() => expect(bodyOf(calls, RESIZE_URL)).toEqual({ zvol: ZVOL, sizeBytes: 47_683 * MIB }));
    expect(posts(calls, "/api/confirmations")).toHaveLength(0);
    expect(await screen.findByText(`${ZVOL} resized to 50.0 GB`)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("takes the size shown on open as the size now, though it rounds down below it", async () => {
    const calls = serveResize(noContent);
    renderApp("/pools/p1/zvols");
    await choose("tank/vm-102-disk-0", "Resize");
    const dialog = within(await screen.findByRole("dialog", { name: "Resize zvol tank/vm-102-disk-0" }));

    expect(newSize().value).toBe("107.374");
    expect(dialog.getByText("That's the size it has now.")).toBeTruthy();
    expect(dialog.queryByText("Shrinking loses the data past the new end.")).toBeNull();
    expect(button("Resize").disabled).toBe(true);

    typeSize("107.373");
    expect(dialog.getByText("Shrinking loses the data past the new end.")).toBeTruthy();
    expect(button("Shrink…").disabled).toBe(false);
    expect(posts(calls, RESIZE_URL)).toHaveLength(0);
  });

  it("refuses a size below 1 MiB, and says the server's invalid-size on the field", async () => {
    serveResize(refuse("invalid-size"));
    const dialog = await openResize();

    typeSize("0.0005");
    expect(dialog.getByText("A zvol is at least 1 MiB.")).toBeTruthy();
    expect(button("Resize").disabled).toBe(true);

    typeSize("50");
    fireEvent.click(button("Resize"));
    expect(await dialog.findByText("The size must be a whole number of MiB, at least 1 MiB.")).toBeTruthy();
  });

  it("warns of a smaller size, and shrinks through the typed confirmation", async () => {
    const calls = serveResize(noContent);
    const dialog = await openResize();

    typeSize("20");
    expect(dialog.getByText("Shrinking loses the data past the new end.")).toBeTruthy();
    expect(dialog.getByText(/NotLost can't see whether a VM or an iSCSI target holds it open/)).toBeTruthy();
    fireEvent.click(button("Shrink…"));

    const confirm = within(await screen.findByRole("dialog", { name: `Shrink zvol ${ZVOL}?` }));
    expect(await confirm.findByText("Lost past the new end")).toBeTruthy();
    expect(confirm.getByText("Size now")).toBeTruthy();
    expect(bodyOf(calls, "/api/confirmations")).toEqual({ operation: "zvol.resize", target: ZVOL, sizeBytes: SHRUNK });
    expect(posts(calls, RESIZE_URL)).toHaveLength(0);

    fireEvent.change(screen.getByRole("textbox", { name: /to confirm/ }), { target: { value: ZVOL } });
    fireEvent.click(button("Shrink zvol"));
    await waitFor(() =>
      expect(bodyOf(calls, RESIZE_URL)).toEqual({
        zvol: ZVOL,
        sizeBytes: SHRUNK,
        confirmation: { id: confirmation(1).confirmationId, typed: ZVOL },
      }),
    );
    expect(await screen.findByText(`${ZVOL} resized to 20.0 GB`)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("goes back to the size when the confirmation is cancelled", async () => {
    serveResize(noContent);
    await openResize();
    typeSize("20");
    fireEvent.click(button("Shrink…"));
    await screen.findByText("Lost past the new end");
    fireEvent.click(button("Cancel"));

    expect(await screen.findByRole("dialog", { name: `Resize zvol ${ZVOL}` })).toBeTruthy();
    expect(newSize().value).toBe("20");
  });

  it("asks to end browsing before a shrink while the Pool is browsed", async () => {
    const calls = serveResize(noContent, browsed);
    await openResize();
    typeSize("20");
    fireEvent.click(button("Shrink…"));

    fireEvent.click(await screen.findByRole("button", { name: "End browsing and shrink" }));
    await screen.findByText("Lost past the new end");
    fireEvent.change(screen.getByRole("textbox", { name: /to confirm/ }), { target: { value: ZVOL } });
    fireEvent.click(button("Shrink zvol"));
    await waitFor(() => expect(bodyOf(calls, RESIZE_URL)).toMatchObject({ sizeBytes: SHRUNK, endBrowsing: true }));
  });

  it("shows the host's message when growing fails", async () => {
    serveResize(failed("cannot set property for 'tank/pve/vm-101-disk-0': out of space"));
    const dialog = await openResize();
    typeSize("5000");
    fireEvent.click(button("Resize"));

    const alert = within(await dialog.findByRole("alert"));
    expect(alert.getByText("Couldn't resize the zvol")).toBeTruthy();
    expect(alert.getByText("cannot set property for 'tank/pve/vm-101-disk-0': out of space")).toBeTruthy();
  });
});
