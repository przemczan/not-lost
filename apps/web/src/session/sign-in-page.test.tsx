import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockApi, noUnseen, renderApp, signedOut, TEST_TIME_ZONE } from "../../test/index.ts";

afterEach(() => {
  vi.useRealTimers();
});

const password = () => screen.getByLabelText<HTMLInputElement>(/^Password/);
const signInButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Sign in" });

function typeAndSubmit(value: string): void {
  fireEvent.change(password(), { target: { value } });
  fireEvent.click(signInButton());
}

describe("Sign in", () => {
  it("shows a password field only, and the reset hint", async () => {
    mockApi({ "GET /api/session": signedOut });
    renderApp("/sign-in");

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeTruthy();
    expect(password().type).toBe("password");
    expect(screen.queryByLabelText(/user name|email/i)).toBeNull();
    expect(screen.getByText("sudo notlost reset-admin").textContent).toBe("sudo notlost reset-admin");
    expect(screen.getByText(/Forgot the password\?/)).toBeTruthy();
  });

  it("signs in with the write header and goes to the page it was asked for", async () => {
    const calls = mockApi({
      "GET /api/session": signedOut,
      "POST /api/session": new Response(null, { status: 204 }),
      "GET /api/notices/summary": noUnseen,
    });
    const router = renderApp("/sign-in?next=%2Faudit");
    await screen.findByRole("heading", { name: "Sign in" });

    typeAndSubmit("hunter2");

    await waitFor(() => expect(router.state.location.pathname).toBe("/audit"));
    const post = calls.find((call) => call.method === "POST");
    expect(post?.body).toBe(JSON.stringify({ password: "hunter2" }));
    expect(post?.headers.get("X-NotLost-Request")).toBe("1");
  });

  it.each(["//evil.example", "https://evil.example", "/\\evil"])("ignores a next that leaves the site: %s", async (next) => {
    mockApi({
      "GET /api/session": signedOut,
      "POST /api/session": new Response(null, { status: 204 }),
      "GET /api/notices/summary": noUnseen,
    });
    const router = renderApp(`/sign-in?next=${encodeURIComponent(next)}`);
    await screen.findByRole("heading", { name: "Sign in" });

    typeAndSubmit("hunter2");

    await waitFor(() => expect(router.state.location.pathname).toBe("/"));
  });

  it("says how many tries are left after a wrong password", async () => {
    mockApi({
      "GET /api/session": signedOut,
      "POST /api/session": () => Response.json({ code: "wrong-password", message: "Wrong password.", triesLeft: 3 }, { status: 401 }),
    });
    renderApp("/sign-in");
    await screen.findByRole("heading", { name: "Sign in" });

    typeAndSubmit("nope");

    expect(await screen.findByText("Wrong password. 3 tries left.")).toBeTruthy();
    expect(password().getAttribute("aria-invalid")).toBe("true");
    expect(password().disabled).toBe(false);
  });

  it("shows the button busy while signing in", async () => {
    mockApi({
      "GET /api/session": signedOut,
      "POST /api/session": () => new Promise<Response>(() => undefined),
    });
    renderApp("/sign-in");
    await screen.findByRole("heading", { name: "Sign in" });

    typeAndSubmit("hunter2");

    await waitFor(() => expect(signInButton().getAttribute("aria-busy")).toBe("true"));
    expect(signInButton().disabled).toBe(true);
  });

  it("is paused after too many attempts, then opens again by itself", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const pausedUntil = new Date(Date.now() + 60_000).toISOString();
    mockApi({ "GET /api/session": () => Response.json({ signedIn: false, pausedUntil, passwordSet: true, timeZone: TEST_TIME_ZONE }) });
    renderApp("/sign-in");

    expect(await screen.findByText("Too many attempts")).toBeTruthy();
    expect(password().disabled).toBe(true);
    expect(signInButton().disabled).toBe(true);

    await act(() => vi.advanceTimersByTimeAsync(61_000));

    expect(screen.queryByText("Too many attempts")).toBeNull();
    expect(password().disabled).toBe(false);
    fireEvent.change(password(), { target: { value: "x" } });
    expect(signInButton().disabled).toBe(false);
  });

  it("pauses straight after the last wrong password", async () => {
    const pausedUntil = new Date(Date.now() + 15 * 60_000).toISOString();
    let pauseStarted = false;
    mockApi({
      "GET /api/session": () =>
        Response.json({ signedIn: false, pausedUntil: pauseStarted ? pausedUntil : null, passwordSet: true, timeZone: TEST_TIME_ZONE }),
      "POST /api/session": () => {
        pauseStarted = true;
        return Response.json({ code: "wrong-password", message: "Wrong password.", triesLeft: 0 }, { status: 401 });
      },
    });
    renderApp("/sign-in");
    await screen.findByRole("heading", { name: "Sign in" });

    typeAndSubmit("nope");

    expect(await screen.findByText("Too many attempts")).toBeTruthy();
    expect(password().disabled).toBe(true);
    expect(signInButton().disabled).toBe(true);
  });

  it("pauses on a 429 answer", async () => {
    const pausedUntil = new Date(Date.now() + 60_000).toISOString();
    mockApi({
      "GET /api/session": signedOut,
      "POST /api/session": () => Response.json({ code: "sign-in-paused", message: "Paused.", pausedUntil }, { status: 429 }),
    });
    renderApp("/sign-in");
    await screen.findByRole("heading", { name: "Sign in" });

    typeAndSubmit("nope");

    expect(await screen.findByText("Too many attempts")).toBeTruthy();
    expect(password().disabled).toBe(true);
  });

  it("points to reset-admin when no password is set", async () => {
    mockApi({
      "GET /api/session": () => Response.json({ signedIn: false, pausedUntil: null, passwordSet: false, timeZone: TEST_TIME_ZONE }),
    });
    renderApp("/sign-in");

    expect(await screen.findByText("No password is set yet")).toBeTruthy();
    expect(password().disabled).toBe(true);
  });

  it("points to reset-admin when the server says no password is set", async () => {
    mockApi({
      "GET /api/session": signedOut,
      "POST /api/session": () => Response.json({ code: "password-not-set", message: "No password." }, { status: 409 }),
    });
    renderApp("/sign-in");
    await screen.findByRole("heading", { name: "Sign in" });

    typeAndSubmit("x");

    expect(await screen.findByText("No password is set yet")).toBeTruthy();
  });
});
