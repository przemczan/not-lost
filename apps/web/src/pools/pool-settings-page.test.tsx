import type { IssuedConfirmation, PoolDestroyView } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  installEventSource,
  makePartitionPool,
  makePoolDetail,
  mockApi,
  noUnseen,
  renderApp,
  retention,
  signedIn,
} from "../../test/index.ts";

type Answers = Parameters<typeof mockApi>[0];

function serve(pool: ReturnType<typeof makePoolDetail>, extra: Answers = {}) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/pools/p1": () => Response.json(pool),
    "GET /api/pools/p1/status": () => Response.json({ status: null }),
    "GET /api/pools/p1/retention": retention(),
    ...extra,
  });
}

/** A Pool with `destroy` as given, else as `makePoolDetail` has it: nothing blocking, its one Disk forgotten. */
const withDestroy = (destroy: Partial<PoolDestroyView>, pool = makePoolDetail()) => ({ ...pool, destroy: { ...pool.destroy, ...destroy } });

/** A Mirror on "d1" (Backup A) and "d2" (Backup B). */
function mirror() {
  const pool = makePoolDetail({ layout: "mirror" });
  return { ...pool, members: [...pool.members, { ...pool.members[0]!, diskId: "d2", diskLabel: "Backup B" }] };
}

const confirmation: IssuedConfirmation = {
  confirmationId: "00000000-0000-4000-8000-000000000001",
  phrase: "tank",
  preview: {
    operation: "pool.destroy",
    pool: "tank",
    guid: "1234567890123456789",
    sizeBytes: 1e12,
    allocatedBytes: 600_000,
    disks: ["WD Elements 25A3"],
    datasets: 3,
    zvols: 1,
    snapshots: 12,
  },
  expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
};

const bodyOf = (calls: ReturnType<typeof mockApi>, url: string): unknown => {
  const call = calls.findLast((item) => item.method === "POST" && item.url === url);
  return call === undefined ? undefined : JSON.parse(call.body ?? "{}");
};

const destroyCard = () => within(screen.getByRole("region", { name: "Destroy pool" }));
const dialog = () => within(screen.getByRole("dialog"));
const destroyButton = () => destroyCard().getByRole<HTMLButtonElement>("button", { name: "Destroy pool…" });

/** Opens Destroy pool, types the Pool's name and presses Destroy pool. */
async function confirmDestroy() {
  fireEvent.click(destroyButton());
  const field = await dialog().findByRole<HTMLInputElement>("textbox", { name: /to confirm/ });
  await waitFor(() => expect(field.disabled).toBe(false));
  fireEvent.change(field, { target: { value: "tank" } });
  fireEvent.click(dialog().getByRole("button", { name: "Destroy pool" }));
}

const identity = () => within(screen.getByRole("region", { name: "Identity" }));
function value(label: string): HTMLElement {
  const element = identity().getByText(label, { selector: "dt" }).nextElementSibling;
  if (!(element instanceof HTMLElement)) throw new Error(`No value for ${label}.`);
  return element;
}

describe("Pool › Settings", () => {
  beforeEach(installEventSource);

  it("shows the Pool's name, GUID, Layout and Disk, as the Settings tab", async () => {
    serve(makePoolDetail());
    renderApp("/pools/p1/settings");

    await screen.findByRole("region", { name: "Identity" });
    expect(value("Name").textContent).toBe("tank");
    expect(value("GUID").textContent).toBe("1234567890123456789");
    expect(value("Layout").textContent).toBe("Single");
    const disks = value("Disks");
    expect(disks.textContent).toBe("Backup A · Whole disk");
    expect(within(disks).getByRole("link", { name: "Backup A" }).getAttribute("href")).toBe("/disks/d1");
    const tabs = within(screen.getByRole("navigation", { name: "Pool sections" }));
    expect(tabs.getByRole("link", { name: "Settings" }).getAttribute("aria-current")).toBe("page");
  });

  it("shows the Partition a Pool is on", async () => {
    serve(makePoolDetail(makePartitionPool(2)));
    renderApp("/pools/p1/settings");

    await screen.findByRole("region", { name: "Identity" });
    expect(value("Disks").textContent).toBe("Backup A · Partition 2");
  });

  it("shows each Disk of a Mirror", async () => {
    const pool = makePoolDetail({ layout: "mirror" });
    serve({
      ...pool,
      members: [...pool.members, { ...pool.members[0]!, diskId: "d2", diskLabel: "Backup B", partitionNumber: 3, wholeDisk: false }],
    });
    renderApp("/pools/p1/settings");

    await screen.findByRole("region", { name: "Identity" });
    expect(value("Layout").textContent).toBe("Mirror");
    const disks = within(value("Disks"));
    expect(disks.getByRole("link", { name: "Backup B" }).getAttribute("href")).toBe("/disks/d2");
    expect(value("Disks").textContent).toBe("Backup A · Whole diskBackup B · Partition 3");
  });

  it("shows the Pool's retention, which datasets have their own, and Edit in Snapshots", async () => {
    serve(makePoolDetail(), {
      "GET /api/pools/p1/retention": retention({ weeks: 1 }, [
        { path: "backups", policy: { days: 7, weeks: 4, months: 12, years: 3 } },
        { path: "pve", policy: { days: 14, weeks: 0, months: 0, years: 0 } },
      ]),
    });
    renderApp("/pools/p1/settings");

    const card = within(await screen.findByRole("region", { name: "Retention" }));
    expect(await card.findByText("7 days, 1 week, 6 months, 0 years")).toBeTruthy();
    expect(card.getByText("2 datasets have their own: backups and pve")).toBeTruthy();
    expect(card.getByRole("link", { name: "Edit in Snapshots" }).getAttribute("href")).toBe("/pools/p1/snapshots");
  });

  it("shows an em dash for retention, still linking to Snapshots, until it loads", async () => {
    serve(makePoolDetail(), { "GET /api/pools/p1/retention": () => new Promise<Response>(() => undefined) });
    renderApp("/pools/p1/settings");

    const card = within(await screen.findByRole("region", { name: "Retention" }));
    expect(card.getByText("—")).toBeTruthy();
    expect(card.getByRole("link", { name: "Edit in Snapshots" }).getAttribute("href")).toBe("/pools/p1/snapshots");
  });

  describe("Destroy pool", () => {
    it("says what goes and which Disk NotLost forgets, and opens the typed confirmation of the Pool's name", async () => {
      const calls = serve(makePoolDetail(), { "POST /api/confirmations": () => Response.json(confirmation) });
      renderApp("/pools/p1/settings");

      await screen.findByRole("region", { name: "Destroy pool" });
      expect(
        destroyCard().getByText(/all its datasets, zvols and snapshots, and its retention settings\. Its run history stays\./),
      ).toBeTruthy();
      expect(destroyCard().getByText("Backup A has no other pool, so NotLost forgets it. Prepare a disk can use it again.")).toBeTruthy();
      expect(destroyButton().disabled).toBe(false);
      expect(bodyOf(calls, "/api/confirmations")).toBeUndefined();

      fireEvent.click(destroyButton());
      expect(await dialog().findByText("3 datasets, 1 zvol, 12 snapshots")).toBeTruthy();
      expect(dialog().getByRole("heading", { name: "Destroy pool tank?" })).toBeTruthy();
    });

    it("names no Disk when each keeps another pool", async () => {
      serve(withDestroy({ disksForgotten: [] }));
      renderApp("/pools/p1/settings");

      await screen.findByRole("region", { name: "Destroy pool" });
      expect(destroyCard().queryByText(/so NotLost forgets it/)).toBeNull();
    });

    it("asks to wake an asleep pool first, and Wake pool wakes it", async () => {
      let woken = 0;
      serve(withDestroy({ blocked: "asleep" }), {
        "POST /api/pools/p1/wake": () => {
          woken += 1;
          return new Response(null, { status: 202 });
        },
      });
      renderApp("/pools/p1/settings");

      await screen.findByRole("region", { name: "Destroy pool" });
      expect(destroyButton().disabled).toBe(true);
      expect(destroyCard().getByText("Wake the pool to destroy it.")).toBeTruthy();
      fireEvent.click(destroyCard().getByRole("button", { name: "Wake pool" }));
      await waitFor(() => expect(woken).toBe(1));
    });

    it("asks to delete or move the Pool's sync jobs first, linking to its Sync jobs", async () => {
      serve(withDestroy({ blocked: "has-jobs", jobCount: 2 }));
      renderApp("/pools/p1/settings");

      await screen.findByRole("region", { name: "Destroy pool" });
      expect(destroyButton().disabled).toBe(true);
      expect(destroyCard().getByText(/Delete or move its 2 sync jobs first\./)).toBeTruthy();
      expect(destroyCard().getByRole("link", { name: "Open Sync jobs" }).getAttribute("href")).toBe("/pools/p1/jobs");
    });

    it("says one sync job in the singular", async () => {
      serve(withDestroy({ blocked: "has-jobs", jobCount: 1 }));
      renderApp("/pools/p1/settings");

      await screen.findByRole("region", { name: "Destroy pool" });
      expect(destroyCard().getByText(/Delete or move its 1 sync job first\./)).toBeTruthy();
    });

    it("waits for a sync run queued or running on the pool", async () => {
      serve(withDestroy({ blocked: "run-active" }));
      renderApp("/pools/p1/settings");

      await screen.findByRole("region", { name: "Destroy pool" });
      expect(destroyButton().disabled).toBe(true);
      expect(destroyCard().getByText("A sync run is queued or running on this pool.")).toBeTruthy();
    });

    it("says to close a pool open read-only first", async () => {
      serve(withDestroy({ blocked: "read-only" }, makePoolDetail({ state: "imported", readOnly: { otherDiskFound: false } })));
      renderApp("/pools/p1/settings");

      await screen.findByRole("region", { name: "Destroy pool" });
      expect(destroyButton().disabled).toBe(true);
      const reason = destroyCard().getByText("The pool is open read-only. Close it first.");
      expect(destroyButton().getAttribute("aria-describedby")).toBe(reason.id);
    });

    it("destroys the pool with the confirmation, says which Disk NotLost forgot and goes to the Disks", async () => {
      const calls = serve(makePoolDetail(), {
        "POST /api/confirmations": () => Response.json(confirmation),
        "POST /api/pools/p1/destroy": () => Response.json({ disksForgotten: [{ id: "d1", label: "Backup A" }] }),
      });
      const router = renderApp("/pools/p1/settings");

      await screen.findByRole("region", { name: "Destroy pool" });
      await confirmDestroy();

      await waitFor(() => expect(router.state.location.pathname).toBe("/disks"));
      expect(bodyOf(calls, "/api/confirmations")).toEqual({ operation: "pool.destroy", target: "tank" });
      expect(bodyOf(calls, "/api/pools/p1/destroy")).toEqual({ confirmation: { id: confirmation.confirmationId, typed: "tank" } });
      expect(await screen.findByText("Pool tank destroyed")).toBeTruthy();
      expect(screen.getByText("NotLost forgot Backup A.")).toBeTruthy();
    });

    it("goes to a Disk of the Pool NotLost keeps", async () => {
      serve(withDestroy({ disksForgotten: [{ id: "d1", label: "Backup A" }] }, mirror()), {
        "POST /api/confirmations": () => Response.json(confirmation),
        "POST /api/pools/p1/destroy": () => Response.json({ disksForgotten: [{ id: "d1", label: "Backup A" }] }),
      });
      const router = renderApp("/pools/p1/settings");

      await screen.findByRole("region", { name: "Destroy pool" });
      await confirmDestroy();

      await waitFor(() => expect(router.state.location.pathname).toBe("/disks/d2"));
      expect(await screen.findByText("Pool tank destroyed")).toBeTruthy();
    });

    it("shows the server's message when the destroy fails, and stays", async () => {
      serve(withDestroy({ disksForgotten: [] }), {
        "POST /api/confirmations": () => Response.json(confirmation),
        "POST /api/pools/p1/destroy": () =>
          Response.json({ code: "destroy-failed", message: "cannot destroy 'tank': pool is busy" }, { status: 502 }),
      });
      const router = renderApp("/pools/p1/settings");

      await screen.findByRole("region", { name: "Destroy pool" });
      await confirmDestroy();

      expect(await dialog().findByText("cannot destroy 'tank': pool is busy")).toBeTruthy();
      expect(router.state.location.pathname).toBe("/pools/p1/settings");
    });
  });
});
