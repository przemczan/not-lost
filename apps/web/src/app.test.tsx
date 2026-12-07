import { render, screen } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createQueryClient } from "./app.tsx";
import { appRoutes } from "./routes.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderShell(): void {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={createMemoryRouter(appRoutes)} />
    </QueryClientProvider>,
  );
}

describe("the shell", () => {
  it("shows the name and the server's health", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockResolvedValue(Response.json({ status: "ok" })));

    renderShell();

    expect(screen.getByText("NotLost")).toBeTruthy();
    expect(await screen.findByText("Server is ok")).toBeTruthy();
  });

  it("says when the server doesn't answer", async () => {
    vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockRejectedValue(new TypeError("Failed to fetch")));

    renderShell();

    expect(await screen.findByText("Server is not answering")).toBeTruthy();
  });
});
