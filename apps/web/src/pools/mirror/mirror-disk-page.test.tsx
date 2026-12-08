import type { DiskPreparation, IssuedConfirmation, MirrorDiskChange, PoolDetail } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  installEventSource,
  makePoolDetail,
  makePoolStatus,
  makeQueue,
  makeRunPage,
  mockApi,
  noUnseen,
  renderApp,
  signedIn,
} from "../../../test/index.ts";
import { makeAddition, makeCandidate, makePreparation } from "../../disks/test-helpers.ts";

const MIRROR = "/api/pools/p1/mirror";
const PREP = "/api/disk-preparations/2-1";

const json =
  (body: unknown, status = 200) =>
  () =>
    Response.json(body, { status });
const noContent = () => new Response(null, { status: 204 });
const refuse =
  (code: string, status = 409) =>
  () =>
    Response.json({ code, message: `Refused: ${code}.` }, { status });

const [stored] = makePoolDetail().members;
const mirrorMembers = [
  { ...stored!, vdevGuid: "111" },
  { ...stored!, diskId: "d2", diskLabel: "Backup B", vdevGuid: "222" },
];

/** A Single Pool's Add a mirror disk at Pick: Backup A stays, 2 TB. */
function change(overrides: Partial<MirrorDiskChange> = {}): MirrorDiskChange {
  return {
    poolId: "p1",
    poolName: "tank",
    mode: "add",
    step: "pick",
    blocked: null,
    staying: { vdevGuid: "111", diskId: "d1", diskLabel: "Backup A", missing: false, sizeBytes: 2_000_000_000_000 },
    leaving: null,
    candidates: [],
    busId: null,
    preparation: null,
    activity: null,
    newVdevGuid: null,
    ...overrides,
  };
}

/** The new disk wiped, as Attach finds it. */
const wipedDisk = (overrides: Partial<DiskPreparation> = {}) =>
  makePreparation({
    step: "partitions",
    beingPrepared: true,
    partitions: [],
    poolsFound: [],
    wiped: { partitions: 2, pools: ["old-backup"] },
    ...overrides,
  });

function issued(preview: IssuedConfirmation["preview"], phrase: string): IssuedConfirmation {
  return {
    confirmationId: "00000000-0000-4000-8000-000000000001",
    phrase,
    preview,
    expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
  };
}

const wipeConfirmation = issued(
  {
    operation: "disk.wipe",
    busId: "2-1",
    fingerprint: "1058:25a3:WX44",
    model: "WD Elements 25A3",
    sizeBytes: 4e12,
    product: "Elements 25A3",
    goes: { partitions: [{ number: 1, sizeBytes: 5e11, fileSystem: "ext4" }], pools: ["old-backup"] },
  },
  "WD Elements 25A3",
);

const replaceConfirmation = issued(
  {
    operation: "pool.replaceMirrorDisk",
    pool: "tank",
    guid: "1234567890123456789",
    leaving: { vdevGuid: "222", disk: null },
    newDisk: { busId: "2-1", fingerprint: "1058:25a3:WX44", model: "WD Elements 25A3", sizeBytes: 4e12 },
  },
  "tank",
);

type Answers = Parameters<typeof mockApi>[0];

/** The app's endpoints around the page; `current` is the flow GET answers, changed as a test goes on. */
function serve(state: { current: MirrorDiskChange; pool: PoolDetail }, extra: Answers = {}) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/disks": () => Response.json({ disks: [] }),
    "GET /api/pools/p1": () => Response.json(state.pool),
    "GET /api/pools/p1/status": () => Response.json({ status: makePoolStatus() }),
    "GET /api/disks/d1/queue": () => Response.json(makeQueue()),
    "GET /api/runs": () => Response.json(makeRunPage()),
    "GET /api/schedules/upcoming": () => Response.json({ timeZone: "UTC", runs: [] }),
    [`POST ${MIRROR}`]: () => Response.json(state.current),
    [`GET ${MIRROR}`]: () => Response.json(state.current),
    [`DELETE ${MIRROR}`]: noContent,
    ...extra,
  });
}

const bodyOf = (calls: ReturnType<typeof mockApi>, method: string, url: string): unknown => {
  const call = calls.findLast((item) => item.method === method && item.url === url);
  return call === undefined ? undefined : JSON.parse(call.body ?? "{}");
};
const sent = (calls: ReturnType<typeof mockApi>, method: string, url: string) =>
  calls.filter((call) => call.method === method && call.url === url);

const steps = () => within(screen.getByRole("navigation", { name: "Steps" }));
const dialog = () => within(screen.getByRole("dialog"));

async function confirmTyped(phrase: string, action: string) {
  const field = await dialog().findByRole<HTMLInputElement>("textbox", { name: /to confirm/ });
  await waitFor(() => expect(field.disabled).toBe(false));
  fireEvent.change(field, { target: { value: phrase } });
  fireEvent.click(dialog().getByRole("button", { name: action }));
}

const imported = makePoolDetail({ state: "imported" });

describe("Add a mirror disk", () => {
  beforeEach(installEventSource);

  it("starts the flow, then picks, wipes, attaches and adds the disk, and Done shows it on the Pool's Overview", async () => {
    const state = {
      pool: imported,
      current: change({ candidates: [{ ...makeCandidate(), tooSmall: false }] }),
    };
    const atWipe = change({ step: "wipe", busId: "2-1", preparation: makePreparation() });
    const atAttach = change({ step: "attach", busId: "2-1", preparation: wipedDisk() });
    const atAdd = change({ step: "add", busId: "2-1", preparation: wipedDisk(), newVdevGuid: "333" });
    const added = wipedDisk({ addition: makeAddition({ status: "added", step: null, label: "Backup B", diskId: "d2" }) });
    const calls = serve(state, {
      "POST /api/confirmations": json(wipeConfirmation),
      [`POST ${PREP}/wipe`]: () => {
        state.current = atAttach;
        return Response.json(wipedDisk());
      },
      [`POST ${MIRROR}/attach`]: () => {
        state.current = atAdd;
        return Response.json(atAdd);
      },
      [`POST ${PREP}/add`]: () => {
        state.current = { ...atAdd, preparation: added };
        return Response.json(added);
      },
    });
    const router = renderApp("/pools/p1/mirror/add");

    expect(await screen.findByRole("heading", { name: "Add a mirror disk" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("radio", { name: /WD Elements 25A3/ }));
    expect(bodyOf(calls, "POST", MIRROR)).toEqual({ mode: "add" });
    expect(steps().getByText("Attach")).toBeTruthy();
    state.current = atWipe;
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    // Pick keeps the disk in the address until Attach.
    await waitFor(() => expect(router.state.location.search).toBe("?busId=2-1"));
    fireEvent.click(await screen.findByRole("button", { name: "Wipe disk…" }));
    expect(screen.getByText(/To/, { selector: "span" }).textContent).toBe("To tank · WD Elements 25A3 · 4.0 TB");
    expect(await dialog().findByText("1058:25a3:WX44")).toBeTruthy();
    await confirmTyped("WD Elements 25A3", "Wipe disk");

    fireEvent.click(await screen.findByRole("button", { name: "Attach" }));
    await waitFor(() => expect(bodyOf(calls, "POST", `${MIRROR}/attach`)).toEqual({ busId: "2-1" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));

    fireEvent.change(await screen.findByRole("textbox", { name: /Label/ }), { target: { value: "Backup B" } });
    fireEvent.click(screen.getByRole("button", { name: "Add disk" }));
    await waitFor(() => expect(bodyOf(calls, "POST", `${PREP}/add`)).toEqual({ label: "Backup B" }));
    expect(steps().getByText("Added as Backup B")).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pools/p1"));
    expect(await screen.findByText("Backup B added as a mirror disk")).toBeTruthy();
    expect(sent(calls, "DELETE", MIRROR).length).toBeGreaterThan(0);
  });

  it("disables a disk smaller than the pool, saying the pool's size", async () => {
    serve({
      pool: imported,
      current: change({
        candidates: [
          { ...makeCandidate(), tooSmall: false },
          { ...makeCandidate({ busId: "3-1", model: "Small disk", sizeBytes: 1e12 }), tooSmall: true },
        ],
      }),
    });
    renderApp("/pools/p1/mirror/add");

    const small = await screen.findByRole<HTMLInputElement>("radio", { name: /Small disk/ });
    expect(small.disabled).toBe(true);
    // The reason on its own line, the disk's facts on the next.
    expect(screen.getByText("Smaller than the pool (2.0 TB)")).toBeTruthy();
    expect(screen.getByText(/^1\.0 TB · Port 3-1 · /)).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /WD Elements 25A3/ }).disabled).toBe(false);
  });

  it("says to wake the pool first while it sleeps, wakes it, and starts once it is imported", async () => {
    const state = { pool: makePoolDetail(), current: change({ candidates: [{ ...makeCandidate(), tooSmall: false }] }) };
    let start = refuse("asleep");
    const calls = serve(state, {
      [`POST ${MIRROR}`]: () => start(),
      "POST /api/pools/p1/wake": () => {
        state.pool = imported;
        start = json(state.current);
        return new Response(null, { status: 202 });
      },
    });
    renderApp("/pools/p1/mirror/add");

    expect(await screen.findByText("Wake the pool first")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Wake pool" }));
    await waitFor(() => expect(sent(calls, "POST", "/api/pools/p1/wake")).toHaveLength(1));
    expect(await screen.findByRole("radio", { name: /WD Elements 25A3/ })).toBeTruthy();
    expect(screen.queryByText("Wake the pool first")).toBeNull();
  });

  it.each([
    ["run-active", "A sync run is using the pool"],
    ["resilvering", "The pool is resilvering"],
    ["wrong-layout", "This pool is a Mirror already"],
  ] as const)("shows the %s block", async (block, title) => {
    serve({ pool: imported, current: change({ blocked: block }) });
    renderApp("/pools/p1/mirror/add");
    expect(await screen.findByText(title)).toBeTruthy();
  });

  it("shows a refused Attach with a clear message", async () => {
    serve(
      { pool: imported, current: change({ step: "attach", busId: "2-1", preparation: wipedDisk() }) },
      { [`POST ${MIRROR}/attach`]: refuse("too-small") },
    );
    renderApp("/pools/p1/mirror/add?busId=2-1");
    fireEvent.click(await screen.findByRole("button", { name: "Attach" }));
    expect(await screen.findByText("This disk is smaller than the pool. Pick a bigger one.")).toBeTruthy();
  });

  it("Cancel leaves the flow and goes back to the Pool", async () => {
    const calls = serve({ pool: imported, current: change({ candidates: [{ ...makeCandidate(), tooSmall: false }] }) });
    const router = renderApp("/pools/p1/mirror/add");
    expect(await screen.findByText("Nothing has changed on any disk.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/pools/p1"));
    expect(sent(calls, "DELETE", MIRROR)).toHaveLength(1);
  });
});

describe("Replace a mirror disk", () => {
  beforeEach(installEventSource);

  const leaving = { vdevGuid: "222", diskId: "d2", diskLabel: "Backup B", missing: true, sizeBytes: null, diskFate: "forgotten" } as const;

  it("replaces through the typed confirmation, then adds the disk; Done names the Disk that leaves and what becomes of it", async () => {
    const atAttach = change({ mode: "replace", step: "attach", busId: "2-1", preparation: wipedDisk(), leaving });
    const atAdd = change({
      mode: "replace",
      step: "add",
      busId: "2-1",
      leaving,
      preparation: wipedDisk({ addition: makeAddition({ status: "added", step: null, label: "Backup C", diskId: "d3" }) }),
    });
    const state = { pool: makePoolDetail({ state: "degraded", layout: "mirror", members: mirrorMembers }), current: atAttach };
    const calls = serve(state, {
      "POST /api/confirmations": json(replaceConfirmation),
      [`POST ${MIRROR}/replace`]: () => {
        state.current = atAdd;
        return Response.json(atAdd);
      },
    });
    const router = renderApp("/pools/p1/mirror/replace?member=222&busId=2-1");

    expect(await screen.findByRole("heading", { name: "Replace a mirror disk" })).toBeTruthy();
    expect(bodyOf(calls, "POST", MIRROR)).toEqual({ mode: "replace", member: "222" });
    expect(steps().getByText("Replace")).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: "Replace…" }));

    expect(await screen.findByRole("dialog", { name: /Replace Backup B in tank\?/ })).toBeTruthy();
    expect(await dialog().findByText("Backup B (Missing)")).toBeTruthy();
    expect(dialog().getByText("1058:25a3:WX44")).toBeTruthy();
    expect(bodyOf(calls, "POST", "/api/confirmations")).toEqual({
      operation: "pool.replaceMirrorDisk",
      target: "tank",
      member: "222",
      busId: "2-1",
    });
    await confirmTyped("tank", "Replace disk");

    await waitFor(() =>
      expect(bodyOf(calls, "POST", `${MIRROR}/replace`)).toEqual({
        busId: "2-1",
        member: "222",
        confirmation: { id: replaceConfirmation.confirmationId, typed: "tank" },
      }),
    );
    await waitFor(() => expect(router.state.location.search).toBe("?member=222"));
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));

    await waitFor(() => expect(router.state.location.pathname).toBe("/pools/p1"));
    expect(await screen.findByText("Backup C replaced Backup B")).toBeTruthy();
    expect(screen.getByText(/It holds no other pool, so NotLost forgets it\./)).toBeTruthy();
  });

  it("shows a failed Replace with the host's message", async () => {
    serve({
      pool: imported,
      current: change({
        mode: "replace",
        step: "attach",
        busId: "2-1",
        preparation: wipedDisk(),
        leaving,
        activity: { status: "failed", message: "cannot replace: device is too small" },
      }),
    });
    renderApp("/pools/p1/mirror/replace?member=222&busId=2-1");
    expect(await screen.findByText("cannot replace: device is too small")).toBeTruthy();
    expect(steps().getByText("Failed")).toBeTruthy();
  });
});
