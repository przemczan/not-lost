import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn, signedOut } from "../test/index.ts";

describe("the app", () => {
  it("sends a visitor who is not signed in to Sign in, remembering the page", async () => {
    mockApi({ "GET /api/session": signedOut });

    const router = renderApp("/audit?page=2");

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(router.state.location.pathname).toBe("/sign-in");
    expect(new URLSearchParams(router.state.location.search).get("next")).toBe("/audit?page=2");
  });

  it("sends a visitor who is signed in past Sign in", async () => {
    mockApi({ "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen });

    const router = renderApp("/sign-in?next=/disks");

    await waitFor(() => expect(router.state.location.pathname).toBe("/disks"));
  });

  it("goes back to the Sign in page when the server says the session is gone", async () => {
    mockApi({
      "GET /api/session": signedIn,
      "GET /api/notices/summary": () => Response.json({ code: "signed-out", message: "Sign in again." }, { status: 401 }),
    });

    const router = renderApp("/disks");

    await waitFor(() => expect(router.state.location.pathname).toBe("/sign-in"));
    expect(new URLSearchParams(router.state.location.search).get("next")).toBe("/disks");
  });
});
