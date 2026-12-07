import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";

const items = ["Overview", "Disks", "Sync jobs", "Run history", "Audit log"];

describe("the frame", () => {
  it("lists the five screens, marks the current one and shows the breadcrumb", async () => {
    mockApi({ "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen });
    renderApp("/disks");

    const nav = await screen.findByRole("navigation", { name: "Main" });
    for (const label of items) expect(within(nav).getByRole("button", { name: new RegExp(label) })).toBeTruthy();
    expect(within(nav).getAllByRole("button")).toHaveLength(5);
    expect(within(nav).getByRole("button", { name: /Disks/ }).getAttribute("aria-current")).toBe("page");
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByText("Disks")).toBeTruthy();
  });

  it("goes to a screen when its item is chosen", async () => {
    mockApi({ "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen });
    const router = renderApp("/");

    fireEvent.click(await screen.findByRole("button", { name: /Sync jobs/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/jobs"));
    expect(screen.getByRole("heading", { name: "Sync jobs" })).toBeTruthy();
  });

  it("shows the unseen count on Run history", async () => {
    mockApi({ "GET /api/session": signedIn, "GET /api/notices/summary": () => Response.json({ unseen: 3 }) });
    renderApp("/");

    expect(await screen.findByRole("button", { name: /^Run history\s*3$/ })).toBeTruthy();
  });

  it("shows no count when nothing is unseen", async () => {
    mockApi({ "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen });
    renderApp("/");

    expect(await screen.findByRole("button", { name: "Run history" })).toBeTruthy();
  });

  it("switches the theme", async () => {
    mockApi({ "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen });
    renderApp("/");

    expect(await screen.findByRole("button", { name: /Switch to (dark|light) theme/ })).toBeTruthy();
  });

  it("signs out from the account menu and leaves for Sign in", async () => {
    const calls = mockApi({
      "GET /api/session": signedIn,
      "GET /api/notices/summary": noUnseen,
      "DELETE /api/session": new Response(null, { status: 204 }),
    });
    const router = renderApp("/");

    fireEvent.click(await screen.findByRole("button", { name: "Account: Admin" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Sign out" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
    expect(calls.find((call) => call.method === "DELETE")?.headers.get("X-NotLost-Request")).toBe("1");
  });
});
