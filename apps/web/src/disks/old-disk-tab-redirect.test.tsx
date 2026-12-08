import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn } from "../../test/index.ts";
import { installEventSource, makeDisk, makeTwoPools } from "./test-helpers.ts";

const base = { "GET /api/session": signedIn, "GET /api/notices/summary": noUnseen };
const QUERY = "?dataset=tank%2Fdocs&snapshot=x";

describe("Old Disk tab addresses", () => {
  beforeEach(installEventSource);

  it.each(["files", "jobs", "snapshots"])("sends /disks/d1/%s to the Disk's one Pool, keeping the query", async (tab) => {
    mockApi({ ...base, "GET /api/disks/d1": () => Response.json(makeDisk()) });
    const router = renderApp(`/disks/d1/${tab}${QUERY}`);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/pools/p1/${tab}`));
    expect(router.state.location.search).toBe(QUERY);
  });

  it("replaces the old address, so Back doesn't return to it", async () => {
    mockApi({ ...base, "GET /api/disks/d1": () => Response.json(makeDisk()) });
    const router = renderApp(`/disks/d1/files${QUERY}`);

    await waitFor(() => expect(router.state.location.pathname).toBe("/pools/p1/files"));
    expect(router.state.historyAction).toBe("REPLACE");
    await act(() => router.navigate(-1));
    expect(router.state.location.pathname).not.toBe("/disks/d1/files");
  });

  it.each(["files", "jobs", "snapshots"])("sends /disks/d1/%s of a Disk with two Pools to the Disk page", async (tab) => {
    mockApi({ ...base, "GET /api/disks/d1": () => Response.json(makeDisk({ pools: makeTwoPools() })) });
    const router = renderApp(`/disks/d1/${tab}${QUERY}`);

    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/d1"));
    expect(router.state.location.search).toBe("");
    expect(await screen.findByRole("heading", { name: "Backup A" })).toBeTruthy();
  });

  it("sends a Disk with no Pool to the Disk page", async () => {
    mockApi({ ...base, "GET /api/disks/d1": () => Response.json(makeDisk({ poolName: null })) });
    const router = renderApp("/disks/d1/files");

    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/d1"));
    expect(router.state.historyAction).toBe("REPLACE");
  });

  it("sends an unknown Disk to its Disk page, which says it isn't found", async () => {
    mockApi({ ...base });
    const router = renderApp("/disks/d9/snapshots");

    await waitFor(() => expect(router.state.location.pathname).toBe("/disks/d9"));
    expect(await screen.findByText("Not found.")).toBeTruthy();
  });

  it("shows loading while the Disk loads", async () => {
    mockApi({ ...base, "GET /api/disks/d1": () => new Promise<Response>(() => undefined) });
    const router = renderApp("/disks/d1/files");

    expect(await screen.findByText("Loading disk…")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/disks/d1/files");
  });
});
