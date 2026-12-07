import type { AuditPage } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";

const photos = { id: "d1", name: "Photos disk" };
const backup = { id: "d2", name: "Backup disk" };

function page(overrides: Partial<AuditPage> = {}): AuditPage {
  return {
    entries: [
      {
        id: 2,
        at: "2026-12-07T14:05:09Z",
        who: "admin",
        action: "snapshot-remove",
        disk: photos,
        result: "succeeded",
        detail: "Removed 2026-11-01",
      },
      {
        id: 1,
        at: "2026-12-06T08:00:00Z",
        who: "admin",
        action: "sync-job-delete",
        disk: null,
        result: "failed",
        detail: "Job was running",
      },
    ],
    page: 1,
    pageCount: 1,
    disks: [photos, backup],
    ...overrides,
  };
}

const previous = () => screen.getByRole<HTMLButtonElement>("button", { name: "Previous" });
const next = () => screen.getByRole<HTMLButtonElement>("button", { name: "Next" });

const base = { "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen };

describe("Audit log", () => {
  it("lists the entries with readable labels, UTC times and results", async () => {
    mockApi({ ...base, "GET /api/audit": () => Response.json(page()) });
    renderApp("/audit");

    const table = await screen.findByRole("table");
    expect(within(table).getByText("Remove snapshot")).toBeTruthy();
    expect(within(table).getByText("Delete sync job")).toBeTruthy();
    expect(within(table).getByText("7 Dec 2026, 14:05:09")).toBeTruthy();
    expect(within(table).getByText("Photos disk")).toBeTruthy();
    expect(within(table).getByText("—")).toBeTruthy();
    expect(within(table).getByText("Succeeded")).toBeTruthy();
    expect(within(table).getByText("Failed")).toBeTruthy();
    expect(within(table).getByText("Removed 2026-11-01")).toBeTruthy();
    expect(screen.getByRole("columnheader", { name: "When (UTC)" })).toBeTruthy();
  });

  it("says nothing has been recorded when there are no entries", async () => {
    mockApi({ ...base, "GET /api/audit": () => Response.json(page({ entries: [], disks: [] })) });
    renderApp("/audit");

    expect(await screen.findByText("Nothing has been recorded yet")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("keeps the header while loading", async () => {
    mockApi({ ...base, "GET /api/audit": () => new Promise<Response>(() => undefined) });
    renderApp("/audit");

    expect(await screen.findByText("Loading the audit log…")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Audit log" })).toBeTruthy();
  });

  it("shows an error and loads again on Try again", async () => {
    let answers = 0;
    mockApi({
      ...base,
      "GET /api/audit": () =>
        ++answers === 1 ? Response.json({ code: "internal", message: "The database is busy." }, { status: 500 }) : Response.json(page()),
    });
    renderApp("/audit");

    expect(await screen.findByText("The database is busy.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Audit log" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("table")).toBeTruthy();
  });

  it("filters by disk and keeps it in the address", async () => {
    const calls = mockApi({ ...base, "GET /api/audit": () => Response.json(page()) });
    const router = renderApp("/audit?page=1");
    await screen.findByRole("table");

    const filter = screen.getByLabelText<HTMLSelectElement>("Disk");
    expect([...filter.options].map((option) => option.text)).toEqual(["All disks", "Photos disk", "Backup disk"]);
    fireEvent.change(filter, { target: { value: "d2" } });

    await waitFor(() => expect(router.state.location.search).toBe("?diskId=d2"));
    await waitFor(() => expect(calls.some((call) => call.url === "/api/audit?page=1&diskId=d2")).toBe(true));
    expect(screen.getByLabelText<HTMLSelectElement>("Disk").value).toBe("d2");
  });

  it("pages with Previous and Next, keeping the page in the address", async () => {
    const calls = mockApi({
      ...base,
      "GET /api/audit": () => Response.json(page({ pageCount: 3 })),
      "GET /api/audit?page=2": () => Response.json(page({ page: 2, pageCount: 3 })),
      "GET /api/audit?page=3": () => Response.json(page({ page: 3, pageCount: 3 })),
    });
    const router = renderApp("/audit");
    await screen.findByRole("table");

    expect(previous().disabled).toBe(true);
    expect(screen.getByText("Page 1 of 3")).toBeTruthy();

    fireEvent.click(next());
    await waitFor(() => expect(router.state.location.search).toBe("?page=2"));
    expect(await screen.findByText("Page 2 of 3")).toBeTruthy();
    expect(calls.some((call) => call.url === "/api/audit?page=2")).toBe(true);

    fireEvent.click(next());
    expect(await screen.findByText("Page 3 of 3")).toBeTruthy();
    expect(next().disabled).toBe(true);

    fireEvent.click(previous());
    await waitFor(() => expect(router.state.location.search).toBe("?page=2"));
  });
});
