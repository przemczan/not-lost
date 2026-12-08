import type { ConfirmationArgument, ConfirmationPreview, IssuedConfirmation } from "@notlost/contracts";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { mockApi } from "../../test/index.ts";
import { createQueryClient } from "../app.tsx";
import { ApiError } from "../fetch-json.ts";
import { TypedConfirmationDialog, type ConfirmOutcome } from "./typed-confirmation-dialog.tsx";

const PHRASE = "tank/pve";
const snapshots = Array.from({ length: 14 }, (_, index) => `tank/pve@notlost-auto-202612${String(index + 1).padStart(2, "0")}T020000Z`);

function issued(overrides: Partial<IssuedConfirmation> = {}, index = 1): IssuedConfirmation {
  return {
    confirmationId: `00000000-0000-4000-8000-00000000000${index}`,
    phrase: PHRASE,
    preview: {
      operation: "dataset.destroy",
      dataset: PHRASE,
      goes: { datasets: [PHRASE], zvols: ["tank/pve/vm-101-disk-0"], snapshots },
      reclaimBytes: 412_000_000_000,
    },
    expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    ...overrides,
  };
}

const refusal = (code: string, status = 409, message = `Refused: ${code}.`) => new ApiError(status, { code, message });

/** Each call to the issue route answers the next confirmation, numbered from 1. */
function serveConfirmations(first: () => Response | Promise<Response> = () => Response.json(issued())) {
  let count = 0;
  return mockApi({
    "POST /api/confirmations": () => {
      count += 1;
      return count === 1 ? first() : Response.json(issued({}, count));
    },
  });
}

function renderDialog(onConfirm: (confirmation: ConfirmationArgument) => Promise<ConfirmOutcome> = () => Promise.resolve()) {
  const props = {
    onConfirm: vi.fn<(confirmation: ConfirmationArgument) => Promise<ConfirmOutcome>>(onConfirm),
    onDone: vi.fn<(preview: ConfirmationPreview) => void>(),
    onClose: vi.fn<() => void>(),
  };
  render(
    <QueryClientProvider client={createQueryClient()}>
      <TypedConfirmationDialog
        request={{ operation: "dataset.destroy", target: PHRASE }}
        title={`Destroy dataset ${PHRASE}?`}
        description="The dataset, everything inside it and their snapshots are destroyed. This can't be undone."
        action="Destroy dataset"
        busyAction="Destroying…"
        noun="destroy"
        warning={<p>Photos copies here.</p>}
        {...props}
      />
    </QueryClientProvider>,
  );
  return props;
}

const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: /to confirm/ });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const type = (text: string) => fireEvent.change(field(), { target: { value: text } });
function formOf(input: HTMLInputElement): HTMLFormElement {
  if (input.form === null) throw new Error("The field has no form.");
  return input.form;
}
const ready = () => screen.findByText("Space freed");

describe("Typed confirmation dialog", () => {
  it("shows the loader while it checks what would go, with the field and button disabled", async () => {
    const answer = Promise.withResolvers<Response>();
    const calls = serveConfirmations(() => answer.promise);
    renderDialog();
    await waitFor(() => expect(calls).toHaveLength(1));

    expect(screen.getByText("Checking what would go…")).toBeTruthy();
    expect(field().disabled).toBe(true);
    expect(button("Destroy dataset").disabled).toBe(true);
    answer.resolve(Response.json(issued()));
    await ready();
  });

  it("shows the preview by kind, the first 5 of each, the space freed, the phrase and the footnote", async () => {
    const calls = serveConfirmations();
    renderDialog();
    await ready();

    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ operation: "dataset.destroy", target: PHRASE });
    const snapshotList = within(screen.getByRole("region", { name: "Snapshots" }));
    expect(snapshotList.getAllByRole("listitem")).toHaveLength(6);
    expect(snapshotList.getByText("and 9 more snapshots")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Zvols" })).getByText("tank/pve/vm-101-disk-0")).toBeTruthy();
    expect(screen.getByText("412 GB")).toBeTruthy();
    expect(screen.getByText("Photos copies here.")).toBeTruthy();
    expect(screen.getByText(/This confirmation expires at \d\d:\d\d, 5 minutes after it was shown. The destroy is written/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Copy/ })).toBeNull();
    expect(field().getAttribute("autocomplete")).toBe("off");
    expect(field().getAttribute("spellcheck")).toBe("false");
  });

  it("heads a destroy's preview What goes", async () => {
    serveConfirmations();
    renderDialog();
    await ready();
    expect(screen.getByRole("heading", { name: "What goes" })).toBeTruthy();
  });

  it("heads a mirror disk replace's preview What changes, as only one side leaves", async () => {
    serveConfirmations(() =>
      Response.json(
        issued({
          preview: {
            operation: "pool.replaceMirrorDisk",
            pool: "documents",
            guid: "987654321",
            leaving: { vdevGuid: "5555", disk: "Samsung T7" },
            newDisk: { busId: "2-1", fingerprint: "1058:25a3:WX44", model: "WD Elements 25A3", sizeBytes: 4_000_000_000_000 },
          },
        }),
      ),
    );
    renderDialog();
    expect(await screen.findByRole("heading", { name: "What changes" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "What goes" })).toBeNull();
  });

  it("enables the button only when the trimmed text equals the phrase exactly", async () => {
    serveConfirmations();
    renderDialog();
    await ready();

    for (const text of ["", "tank/pv", "tank/PVE", "tank/pve/x"]) {
      type(text);
      expect(button("Destroy dataset").disabled).toBe(true);
    }
    type("  tank/pve ");
    expect(button("Destroy dataset").disabled).toBe(false);
  });

  it("sends the id and the trimmed text on Enter, and is done", async () => {
    serveConfirmations();
    const props = renderDialog();
    await ready();

    type("tank/pve ");
    fireEvent.submit(formOf(field()));
    await waitFor(() => expect(props.onDone).toHaveBeenCalledWith(issued().preview));
    expect(props.onConfirm).toHaveBeenCalledWith({ id: issued().confirmationId, typed: PHRASE });
  });

  it("does not submit on Enter before the text matches", async () => {
    serveConfirmations();
    const props = renderDialog();
    await ready();

    type("tank/p");
    fireEvent.submit(formOf(field()));
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  it("refuses before any preview, with only Close", async () => {
    serveConfirmations(() =>
      Response.json({ code: "target-in-use", message: "tank/pve is mounted elsewhere: /srv/pve." }, { status: 409 }),
    );
    const props = renderDialog();

    expect(await screen.findByText("tank/pve is mounted elsewhere: /srv/pve.")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Destroy dataset" })).toBeNull();
    // The footer's Close and the title's close button are all it has.
    const buttons = screen.getAllByRole("button");
    expect(buttons.map((item) => item.textContent || item.getAttribute("aria-label"))).toEqual(["Close", "Close"]);
    const [, footerClose] = buttons;
    if (footerClose === undefined) throw new Error("No Close button.");
    fireEvent.click(footerClose);
    expect(props.onClose).toHaveBeenCalled();
  });

  it("says a target that holds the system is never touched", async () => {
    serveConfirmations(() => Response.json({ code: "target-system", message: "system" }, { status: 409 }));
    renderDialog();
    expect(await screen.findByText("This holds the system. NotLost never touches it.")).toBeTruthy();
  });

  it("on a mismatch shows the field error and gets a fresh preview", async () => {
    const calls = serveConfirmations();
    const props = renderDialog(() => Promise.reject(refusal("confirmation-mismatch")));
    await ready();

    type(PHRASE);
    fireEvent.click(button("Destroy dataset"));
    expect(await screen.findByText(`That doesn't match. Type ${PHRASE} exactly.`)).toBeTruthy();
    await waitFor(() => expect(calls.filter((call) => call.url === "/api/confirmations")).toHaveLength(2));
    await ready();
    expect(field().value).toBe(PHRASE);
    // The next try sends the fresh confirmation.
    props.onConfirm.mockImplementation(() => Promise.resolve());
    fireEvent.click(button("Destroy dataset"));
    await waitFor(() => expect(props.onConfirm).toHaveBeenLastCalledWith({ id: issued({}, 2).confirmationId, typed: PHRASE }));
  });

  it("on expiry warns, clears and disables the field, and shows a fresh preview on request", async () => {
    const calls = serveConfirmations();
    renderDialog(() => Promise.reject(refusal("confirmation-expired")));
    await ready();

    type(PHRASE);
    fireEvent.click(button("Destroy dataset"));
    expect(await screen.findByText("This confirmation expired.")).toBeTruthy();
    expect(field().value).toBe("");
    expect(field().disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Destroy dataset" })).toBeNull();

    fireEvent.click(button("Show a fresh preview"));
    await ready();
    expect(calls.filter((call) => call.url === "/api/confirmations")).toHaveLength(2);
    expect(field().disabled).toBe(false);
  });

  it("expires by itself once the 5 minutes pass", async () => {
    serveConfirmations(() => Response.json(issued({ expiresAt: new Date(Date.now() + 50).toISOString() })));
    renderDialog();
    expect(await screen.findByText("This confirmation expired.")).toBeTruthy();
  });

  it("when stale warns, shows the fresh preview and clears the field", async () => {
    let count = 0;
    mockApi({
      "POST /api/confirmations": () => {
        count += 1;
        const fresh = issued({}, count);
        return Response.json(count === 1 ? fresh : { ...fresh, preview: { ...fresh.preview, reclaimBytes: 413_000_000_000 } });
      },
    });
    renderDialog(() => Promise.reject(refusal("confirmation-stale")));
    await ready();

    type(PHRASE);
    fireEvent.click(button("Destroy dataset"));
    expect(await screen.findByText("What would go has changed. Check the new preview and type the name again.")).toBeTruthy();
    expect(await screen.findByText("413 GB")).toBeTruthy();
    expect(field().value).toBe("");
    expect(button("Destroy dataset").disabled).toBe(true);
  });

  it("while working shows the busy button and disables Cancel and closing", async () => {
    serveConfirmations();
    const finish = Promise.withResolvers<undefined>();
    renderDialog(() => finish.promise);
    await ready();

    type(PHRASE);
    fireEvent.click(button("Destroy dataset"));
    const busy = await screen.findByRole<HTMLButtonElement>("button", { name: "Destroying…" });
    expect(busy.disabled).toBe(true);
    expect(button("Cancel").disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    await act(async () => finish.resolve(undefined));
  });

  it("on a failure shows the host's message, says the audit log has the entry, and tries again with a fresh preview", async () => {
    const calls = serveConfirmations();
    renderDialog(() => Promise.reject(refusal("zfs-failed", 502, "cannot destroy 'tank/pve': dataset is busy")));
    await ready();

    type(PHRASE);
    fireEvent.click(button("Destroy dataset"));
    const alert = within(await screen.findByRole("alert"));
    expect(alert.getByText("The destroy failed")).toBeTruthy();
    expect(alert.getByText("The audit log has the entry.")).toBeTruthy();
    expect(alert.getByText("cannot destroy 'tank/pve': dataset is busy")).toBeTruthy();

    fireEvent.click(button("Try again"));
    await ready();
    expect(calls.filter((call) => call.url === "/api/confirmations")).toHaveLength(2);
    expect(field().value).toBe("");
  });

  it("doesn't mention the audit log when the helper is out of reach, as nothing ran", async () => {
    serveConfirmations();
    renderDialog(() => Promise.reject(refusal("helper-unavailable", 503, "The helper cannot be reached.")));
    await ready();

    type(PHRASE);
    fireEvent.click(button("Destroy dataset"));
    const alert = within(await screen.findByRole("alert"));
    expect(alert.getByText("The destroy failed")).toBeTruthy();
    expect(alert.queryByText("The audit log has the entry.")).toBeNull();
  });

  it("is done when the operation succeeds: the caller gets the preview to say what went", async () => {
    serveConfirmations();
    const props = renderDialog();
    await ready();

    type(PHRASE);
    fireEvent.click(button("Destroy dataset"));
    await waitFor(() => expect(props.onDone).toHaveBeenCalledTimes(1));
    expect(props.onDone.mock.calls[0]?.[0]).toMatchObject({ dataset: PHRASE, reclaimBytes: 412_000_000_000 });
  });

  it("leaves the dialog alone when the caller takes a refusal over", async () => {
    serveConfirmations();
    const props = renderDialog(() => Promise.resolve("taken-over"));
    await ready();

    type(PHRASE);
    fireEvent.click(button("Destroy dataset"));
    await waitFor(() => expect(props.onConfirm).toHaveBeenCalled());
    expect(props.onDone).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
