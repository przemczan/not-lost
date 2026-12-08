import type { IssuedConfirmation, PoolAddition, PoolSpaceView } from "@notlost/contracts";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { installEventSource, makeDisk, mockApi, noUnseen, renderApp, signedIn } from "../../../test/index.ts";

const SPACE = "/api/disks/d1/pool-space";
const ADDITIONS = "/api/disks/d1/pool-additions";
const MIB = 1024 * 1024;

type Answers = Parameters<typeof mockApi>[0];

/**
 * Backup A, 4 TB: tank on Partition 1, an empty Partition 2, a destroyed pool on 3, ext4 on 4, then 500 GB free; the
 * host has vault on another disk.
 */
function view(overrides: Partial<PoolSpaceView> = {}): PoolSpaceView {
  return {
    diskId: "d1",
    diskLabel: "Backup A",
    busId: "2-1",
    sizeBytes: 4_000_000_000_000,
    blocked: null,
    spaces: [
      { kind: "refused-partition", number: 1, sizeBytes: 2_000_000_000_000, reason: "pool-label", found: "tank", poolId: "p1" },
      { kind: "empty-partition", number: 2, sizeBytes: 400_000_000_000 },
      { kind: "destroyed-pool", number: 3, sizeBytes: 600_000_000_000, oldPool: { name: "old-backup", guid: "4242" } },
      { kind: "refused-partition", number: 4, sizeBytes: 500_000_000_000, reason: "file-system", found: "ext4", poolId: null },
      { kind: "free-space", startBytes: 3_500_000_000_000, sizeBytes: 500_000_000_000 },
    ],
    pools: [{ id: "p1", name: "tank" }],
    takenPoolNames: ["tank", "vault"],
    ...overrides,
  };
}

function addition(overrides: Partial<PoolAddition> = {}): PoolAddition {
  return {
    id: "a1",
    diskId: "d1",
    diskLabel: "Backup A",
    step: "exporting",
    poolName: "media",
    space: { kind: "free-space", startBytes: 3_500_000_000_000, sizeBytes: "rest" },
    exportedPools: [{ guid: "111", poolId: "p1", name: "tank", reimported: null, message: null }],
    poolId: null,
    error: null,
    startedAt: "2026-12-08T10:00:00.000Z",
    updatedAt: "2026-12-08T10:00:00.000Z",
    ...overrides,
  };
}

const clearConfirmation: IssuedConfirmation = {
  confirmationId: "00000000-0000-4000-8000-000000000001",
  phrase: "old-backup",
  preview: {
    operation: "partition.clearDestroyedPool",
    busId: "2-1",
    fingerprint: "1058:2621:WX12",
    disk: "WD Elements 2TB",
    partition: { number: 3, uuid: "c3", sizeBytes: 600_000_000_000 },
    oldPool: { name: "old-backup", guid: "4242" },
  },
  expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
};

function serve(extra: Answers = {}) {
  return mockApi({
    "GET /api/session": signedIn,
    "GET /api/notices/summary": noUnseen,
    "GET /api/disks": () => Response.json({ disks: [] }),
    "GET /api/disks/d1": () => Response.json(makeDisk()),
    [`GET ${SPACE}`]: () => Response.json(view()),
    ...extra,
  });
}

const bodyOf = (calls: ReturnType<typeof mockApi>, method: string, url: string): unknown => {
  const call = calls.findLast((item) => item.method === method && item.url === url);
  return call === undefined ? undefined : JSON.parse(call.body ?? "{}");
};

const steps = () => within(screen.getByRole("navigation", { name: "Steps" }));
const dialog = () => within(screen.getByRole("dialog"));
const card = (title: string) => within(screen.getByRole("region", { name: title }));
const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>("radio", { name });

/** Picks a space, names the Pool, and goes on to Create. */
async function toCreate(space: RegExp, name = "media") {
  fireEvent.click(await screen.findByRole("radio", { name: space }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  fireEvent.change(await screen.findByRole("textbox", { name: /Pool name/ }), { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  await screen.findByRole("button", { name: /^Add pool/ });
}

describe("Add a pool", () => {
  beforeEach(installEventSource);

  it("lists each space with its size, the refused Partitions disabled with why", async () => {
    serve();
    renderApp("/disks/d1/add-pool");

    expect(await screen.findByRole("heading", { name: "Add a pool" })).toBeTruthy();
    expect(await screen.findByText("Backup A · 4.0 TB")).toBeTruthy();
    expect(radio(/Partition 2/).disabled).toBe(false);
    expect(screen.getByText("400 GB · Empty")).toBeTruthy();
    expect(radio(/Partition 3/).disabled).toBe(false);
    expect(screen.getByText("600 GB · Destroyed pool old-backup: its label is cleared first")).toBeTruthy();
    expect(radio(/Free space/).disabled).toBe(false);
    expect(radio(/Partition 1/).disabled).toBe(true);
    expect(screen.getByText("2.0 TB · Holds the pool tank")).toBeTruthy();
    expect(radio(/Partition 4/).disabled).toBe(true);
    expect(screen.getByText("500 GB · Holds a file system: ext4")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Continue" }).disabled).toBe(true);
    expect(steps().getAllByText("Now")).toHaveLength(1);
  });

  it("names the other refusals: a known pool and an unknown signature", async () => {
    serve({
      [`GET ${SPACE}`]: () =>
        Response.json(
          view({
            spaces: [
              { kind: "refused-partition", number: 1, sizeBytes: 1e12, reason: "known-pool", found: "old", poolId: null },
              { kind: "refused-partition", number: 2, sizeBytes: 1e12, reason: "unknown-signature", found: "crypto_LUKS", poolId: null },
              { kind: "free-space", startBytes: 2e12, sizeBytes: 2e12 },
            ],
          }),
        ),
    });
    renderApp("/disks/d1/add-pool");

    expect(await screen.findByText("1.0 TB · Holds the destroyed pool old, which this host still knows")).toBeTruthy();
    expect(screen.getByText("1.0 TB · Holds data NotLost doesn't recognise: crypto_LUKS")).toBeTruthy();
  });

  it("says it is reading the disk", async () => {
    serve({ [`GET ${SPACE}`]: () => new Promise<Response>(() => undefined) });
    renderApp("/disks/d1/add-pool");

    expect(await screen.findByText("Reading the disk…")).toBeTruthy();
  });

  it("says why it couldn't read the disk, with Try again", async () => {
    const state = {
      answer: () => Response.json({ code: "helper-unavailable", message: "The helper is not answering." }, { status: 503 }),
    };
    serve({ [`GET ${SPACE}`]: () => state.answer() });
    renderApp("/disks/d1/add-pool");
    expect(await screen.findByText("Couldn't read the disk")).toBeTruthy();
    expect(screen.getByText("The helper is not answering.")).toBeTruthy();
    state.answer = () => Response.json(view());
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("radio", { name: /Partition 2/ })).toBeTruthy();
  });

  it("says why when the disk offers nothing, and offers no space and no Check again", async () => {
    serve({ [`GET ${SPACE}`]: () => Response.json(view({ blocked: "whole-disk-pool", spaces: [] })) });
    renderApp("/disks/d1/add-pool");

    expect(await screen.findByText("A pool uses the whole disk")).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check again" })).toBeNull();
  });

  it("offers Check again while a pool on the disk is in use, and says when checking again fails", async () => {
    const state = { answer: () => Response.json(view({ blocked: "run-active" })) };
    const calls = serve({ [`GET ${SPACE}`]: () => state.answer() });
    renderApp("/disks/d1/add-pool");

    expect(await screen.findByText("A run is using this disk")).toBeTruthy();
    expect(screen.queryByRole("radio")).toBeNull();
    state.answer = () => Response.json({ code: "helper-unavailable", message: "The helper is not answering." }, { status: 503 });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Couldn't check again: The helper is not answering.")).toBeTruthy();
    expect(screen.getByText("A run is using this disk")).toBeTruthy();
    expect(calls.filter((call) => call.url === SPACE)).toHaveLength(2);

    state.answer = () => Response.json(view());
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByRole("radio", { name: /Partition 2/ })).toBeTruthy();
    expect(screen.queryByText(/Couldn't check again/)).toBeNull();
  });

  it("checks a size typed for free space, and adds into the rest of it by default", async () => {
    const calls = serve({ [`POST ${ADDITIONS}`]: () => Response.json(addition(), { status: 202 }) });
    renderApp("/disks/d1/add-pool");

    fireEvent.click(await screen.findByRole("radio", { name: /Free space/ }));
    expect(radio(/Rest of the free space/).checked).toBe(true);
    fireEvent.click(radio(/A size/));
    const amount = screen.getByRole("textbox", { name: "Size" });
    fireEvent.change(amount, { target: { value: "600" } });
    expect(screen.getByText("Larger than the free space (500 GB). To use all of it, choose Rest of the free space.")).toBeTruthy();
    fireEvent.change(amount, { target: { value: "0.01" } });
    expect(screen.getByText("A pool needs at least 64 MiB.")).toBeTruthy();
    fireEvent.change(amount, { target: { value: "200" } });
    expect(screen.queryByText(/Larger than the free space/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    fireEvent.change(await screen.findByRole("textbox", { name: /Pool name/ }), { target: { value: "media" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(await card("Create").findByText("New partition in free space · 200 GB")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add pool" }));
    await waitFor(() =>
      expect(bodyOf(calls, "POST", ADDITIONS)).toEqual({
        space: { kind: "free-space", startBytes: 3_500_000_000_000, sizeBytes: Math.floor(200e9 / MIB) * MIB },
        name: "media",
      }),
    );
  });

  it("checks the pool's name as it is typed", async () => {
    serve();
    renderApp("/disks/d1/add-pool");

    fireEvent.click(await screen.findByRole("radio", { name: /Partition 2/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    expect(screen.getByText("Enter a pool name.")).toBeTruthy();
    const field = screen.getByRole("textbox", { name: /Pool name/ });
    fireEvent.change(field, { target: { value: "2pool" } });
    expect(screen.getByText("Start with a letter, then use letters, digits, _ . : and - only.")).toBeTruthy();
    fireEvent.change(field, { target: { value: "tank" } });
    expect(screen.getByText("A pool called tank is already on this host.")).toBeTruthy();
    // A pool on another disk of this host takes its name too.
    fireEvent.change(field, { target: { value: "vault" } });
    expect(screen.getByText("A pool called vault is already on this host.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByRole("textbox", { name: /Pool name/ })).toBeTruthy();
    expect(screen.getByText("Pool defaults")).toBeTruthy();
  });

  it("adds on an empty Partition, saying the disk's other pools are exported meanwhile, and shows the progress", async () => {
    const state = { current: addition({ space: { kind: "empty-partition", number: 2 } }) };
    const calls = serve({
      [`POST ${ADDITIONS}`]: () => Response.json(state.current, { status: 202 }),
      "GET /api/pool-additions/a1": () => Response.json(state.current),
    });
    const router = renderApp("/disks/d1/add-pool");
    await toCreate(/Partition 2/);

    expect(screen.getByText("The disk's other pools are exported meanwhile")).toBeTruthy();
    expect(screen.getByText(/exported while the pool is added, and imported again afterwards/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add pool" }));
    await waitFor(() => expect(bodyOf(calls, "POST", ADDITIONS)).toEqual({ space: { kind: "empty-partition", number: 2 }, name: "media" }));
    await waitFor(() => expect(router.state.location.search).toBe("?additionId=a1"));

    const progress = within(await screen.findByRole("list", { name: "Adding the pool" }));
    expect(progress.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Exporting the disk's other pools: tankin progress",
      "Creating mediawaiting",
      "Importing tank againwaiting",
    ]);
    state.current = { ...state.current, step: "exported" };
    await waitFor(() => expect(progress.getByText("Creating media").closest("li")?.getAttribute("aria-current")).toBe("step"), {
      timeout: 3000,
    });
  });

  it("shows a refusal of the Add", async () => {
    serve({
      [`POST ${ADDITIONS}`]: () =>
        Response.json({ code: "name-taken", message: "A pool named media is already on this host." }, { status: 409 }),
    });
    renderApp("/disks/d1/add-pool");
    await toCreate(/Partition 2/);

    fireEvent.click(screen.getByRole("button", { name: "Add pool" }));
    expect(await screen.findByText("A pool named media is already on this host.")).toBeTruthy();
  });

  it("asks to type the destroyed pool's name before clearing its label", async () => {
    const calls = serve({
      "POST /api/confirmations": () => Response.json(clearConfirmation),
      [`POST ${ADDITIONS}`]: () => Response.json(addition({ space: { kind: "destroyed-pool", number: 3 } }), { status: 202 }),
      "GET /api/pool-additions/a1": () => Response.json(addition({ space: { kind: "destroyed-pool", number: 3 } })),
    });
    const router = renderApp("/disks/d1/add-pool");
    await toCreate(/Partition 3/);

    fireEvent.click(screen.getByRole("button", { name: "Add pool…" }));
    await waitFor(() =>
      expect(bodyOf(calls, "POST", "/api/confirmations")).toEqual({
        operation: "partition.clearDestroyedPool",
        target: "2-1",
        partition: 3,
      }),
    );
    expect(await dialog().findByText("4242")).toBeTruthy();
    expect(dialog().getByText("WD Elements 2TB")).toBeTruthy();
    const field = dialog().getByRole<HTMLInputElement>("textbox", { name: /to confirm/ });
    await waitFor(() => expect(field.disabled).toBe(false));
    fireEvent.change(field, { target: { value: "old-backup" } });
    fireEvent.click(dialog().getByRole("button", { name: "Clear label and add pool" }));

    await waitFor(() =>
      expect(bodyOf(calls, "POST", ADDITIONS)).toEqual({
        space: { kind: "destroyed-pool", number: 3 },
        name: "media",
        confirmation: { id: clearConfirmation.confirmationId, typed: "old-backup" },
      }),
    );
    await waitFor(() => expect(router.state.location.search).toBe("?additionId=a1"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Clearing the destroyed pool's label")).toBeTruthy();
  });

  it("shows a refusal of the Add inside the destroyed pool's dialog on the Create card", async () => {
    serve({
      "POST /api/confirmations": () => Response.json(clearConfirmation),
      [`POST ${ADDITIONS}`]: () => Response.json({ code: "run-active", message: "A pool on this disk is in a run." }, { status: 409 }),
    });
    const router = renderApp("/disks/d1/add-pool");
    await toCreate(/Partition 3/);

    fireEvent.click(screen.getByRole("button", { name: "Add pool…" }));
    expect(await dialog().findByText(/The label clear is written to the audit log/)).toBeTruthy();
    const field = dialog().getByRole<HTMLInputElement>("textbox", { name: /to confirm/ });
    await waitFor(() => expect(field.disabled).toBe(false));
    fireEvent.change(field, { target: { value: "old-backup" } });
    fireEvent.click(dialog().getByRole("button", { name: "Clear label and add pool" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(card("Create").getByText("Couldn't add the pool")).toBeTruthy();
    expect(card("Create").getByText("A pool on this disk is in a run.")).toBeTruthy();
    expect(router.state.location.search).toBe("");
  });

  it("shows the progress from the first step it takes while it exports nothing", async () => {
    serve({ "GET /api/pool-additions/a1": () => Response.json(addition({ exportedPools: [] })) });
    renderApp("/disks/d1/add-pool?additionId=a1");

    const progress = within(await screen.findByRole("list", { name: "Adding the pool" }));
    expect(progress.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "Writing the partitionin progress",
      "Creating mediawaiting",
    ]);
  });

  it("offers the disk and Start again for an addition that isn't stored", async () => {
    serve();
    const router = renderApp("/disks/d1/add-pool?additionId=gone");

    expect(await screen.findByText("This addition isn't stored")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open disk" }).getAttribute("href")).toBe("/disks/d1");
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(await screen.findByRole("radio", { name: /Partition 2/ })).toBeTruthy();
  });

  it("resumes an Add from the address, and once done offers Open pool and Create sync job", async () => {
    const calls = serve({
      "GET /api/pool-additions/a1": () =>
        Response.json(
          addition({
            step: "done",
            poolId: "p9",
            exportedPools: [{ guid: "111", poolId: "p1", name: "tank", reimported: true, message: null }],
          }),
        ),
    });
    renderApp("/disks/d1/add-pool?additionId=a1");

    await screen.findByRole("link", { name: "Open pool" });
    expect(card("Create").getByText("Pool added")).toBeTruthy();
    expect(screen.getByText(/is added to Backup A/).textContent).toBe("media is added to Backup A.");
    expect(screen.getByText("imported again")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open pool" }).getAttribute("href")).toBe("/pools/p9");
    expect(screen.getByRole("link", { name: "Create sync job" }).getAttribute("href")).toBe("/jobs/new?poolId=p9");
    expect(steps().getByText("Free space · the rest")).toBeTruthy();
    expect(steps().getByText("media")).toBeTruthy();
    // A resumed Add doesn't read the disk's spaces again, which would wake it.
    expect(calls.some((call) => call.url === SPACE)).toBe(false);
  });

  it("shows a failed Add with the host's message and a failed re-import, and Try again reads the disk again", async () => {
    const calls = serve({
      "GET /api/pool-additions/a1": () =>
        Response.json(
          addition({
            step: "failed",
            error: { code: "create-failed", message: "cannot create 'media': I/O error" },
            exportedPools: [
              { guid: "111", poolId: "p1", name: "tank", reimported: true, message: null },
              { guid: "222", poolId: "p2", name: "photos", reimported: false, message: "cannot import 'photos': no such pool" },
            ],
          }),
        ),
    });
    const router = renderApp("/disks/d1/add-pool?additionId=a1");

    expect(await screen.findByText("Couldn't add the pool")).toBeTruthy();
    expect(screen.getByText("cannot create 'media': I/O error")).toBeTruthy();
    const others = within(screen.getByRole("region", { name: "The disk's other pools" }));
    expect(others.getByText("imported again")).toBeTruthy();
    expect(others.getByText("cannot import 'photos': no such pool")).toBeTruthy();
    expect(steps().getByText("Failed")).toBeTruthy();
    expect(screen.getByText("photos isn't imported again.")).toBeTruthy();
    expect(screen.queryByText("The disk's other pools are imported again.")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(router.state.location.search).toBe(""));
    expect(await screen.findByRole("radio", { name: /Partition 2/ })).toBeTruthy();
    expect(calls.some((call) => call.url === SPACE)).toBe(true);

    // The failed Add's name is kept, though this page never had it typed.
    fireEvent.click(radio(/Partition 2/));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect((await screen.findByRole<HTMLInputElement>("textbox", { name: /Pool name/ })).value).toBe("media");
  });

  it("says the other pools are imported again once each is", async () => {
    serve({
      "GET /api/pool-additions/a1": () =>
        Response.json(
          addition({
            step: "failed",
            error: { code: "create-failed", message: "cannot create 'media': I/O error" },
            exportedPools: [{ guid: "111", poolId: "p1", name: "tank", reimported: true, message: null }],
          }),
        ),
    });
    renderApp("/disks/d1/add-pool?additionId=a1");

    expect(await screen.findByText("The disk's other pools are imported again.")).toBeTruthy();
  });
});
