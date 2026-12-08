import type { DiskPreparation, IssuedConfirmation } from "@notlost/contracts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { mockApi, noUnseen, renderApp, signedIn } from "../../../test/index.ts";
import { installEventSource, makeAddition, makeCandidate, makePreparation, makePreparationPool, MockEventSource } from "../test-helpers.ts";
import { partitionBytes } from "./partitions-step.tsx";

const PREP = "/api/disk-preparations/2-1";

const base = {
  "GET /api/session": signedIn,
  "GET /api/notices/summary": noUnseen,
  "GET /api/disks": () => Response.json({ disks: [] }),
};

const json =
  (body: unknown, status = 200) =>
  () =>
    Response.json(body, { status });
const serve = (preparation: DiskPreparation) => json(preparation);

/** At Partitions: wiped, with what went. */
const wiped = (overrides: Partial<DiskPreparation> = {}) =>
  makePreparation({
    step: "partitions",
    beingPrepared: true,
    partitions: [],
    poolsFound: [],
    wiped: { partitions: 2, pools: ["old-backup"] },
    ...overrides,
  });

/** At Pools: two partitions written, a row for each. */
const atPools = (overrides: Partial<DiskPreparation> = {}) =>
  wiped({
    step: "pools",
    partitions: [
      { number: 1, uuid: "b1", typeGuid: "6A898CC3", startBytes: 1_048_576, sizeBytes: 1_000_000_000_000, fileSystem: null, label: null },
      {
        number: 2,
        uuid: "b2",
        typeGuid: "6A898CC3",
        startBytes: 1_000_001_048_576,
        sizeBytes: 3_000_000_000_000,
        fileSystem: null,
        label: null,
      },
    ],
    pools: [makePreparationPool({ partition: 1 }), makePreparationPool({ partition: 2, sizeBytes: 3_000_000_000_000 })],
    ...overrides,
  });

const created = (partition: number, name: string) =>
  makePreparationPool({ partition, name, status: "created", guid: `${partition}00`, sizeBytes: partition === 1 ? 1e12 : 3e12 });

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

const destroyConfirmation = (pool: string) =>
  issued(
    {
      operation: "pool.destroy",
      pool,
      guid: "100",
      sizeBytes: 1e12,
      allocatedBytes: 600_000,
      disks: ["WD Elements 25A3"],
      datasets: 1,
      zvols: 0,
      snapshots: 0,
    },
    pool,
  );

const bodyOf = (calls: ReturnType<typeof mockApi>, url: string): unknown => {
  const call = calls.findLast((item) => item.method === "POST" && item.url === url);
  return call === undefined ? undefined : JSON.parse(call.body ?? "{}");
};

const steps = () => within(screen.getByRole("navigation", { name: "Steps" }));
const dialog = () => within(screen.getByRole("dialog"));

/** Types the phrase into the open typed confirmation and presses its danger button. */
async function confirmTyped(phrase: string, action: string) {
  const field = await dialog().findByRole<HTMLInputElement>("textbox", { name: /to confirm/ });
  await waitFor(() => expect(field.disabled).toBe(false));
  fireEvent.change(field, { target: { value: phrase } });
  fireEvent.click(dialog().getByRole("button", { name: action }));
}

describe("Prepare a disk", () => {
  beforeEach(installEventSource);

  describe("Pick a disk", () => {
    it("lists the USB disks with what is on them, the blocked ones disabled with why, and goes on with the one picked", async () => {
      const calls = mockApi({
        ...base,
        "GET /api/disk-preparations/candidates": json({
          candidates: [
            makeCandidate({ layout: { empty: false, partitions: 2, fileSystems: ["ext4", "ntfs"], pools: [] } }),
            makeCandidate({
              busId: "3-1",
              model: "Samsung T7",
              layout: { empty: false, partitions: 1, fileSystems: [], pools: ["old-backup"] },
            }),
            makeCandidate({ busId: "3-2", model: "Seagate", layout: null, blocked: { reason: "added", diskId: "d1", label: "Backup A" } }),
            makeCandidate({
              busId: "3-3",
              model: "Kingston",
              layout: null,
              blocked: { reason: "target-in-use", message: "mounted at /media/usb" },
            }),
            makeCandidate({ busId: "3-4", model: "SanDisk", layout: null, blocked: { reason: "target-system" } }),
          ],
        }),
        [`GET ${PREP}`]: serve(makePreparation()),
      });
      const router = renderApp("/disks/prepare");

      const wd = await screen.findByRole<HTMLInputElement>("radio", { name: /WD Elements 25A3/ });
      expect(screen.getByText(/4\.0 TB · Port 2-1 · Serial WX44 · 2 partitions: ext4, ntfs/)).toBeTruthy();
      expect(screen.getByText(/1 partition · 1 ZFS pool: old-backup/)).toBeTruthy();
      // Each reason on its own line, apart from the disk's facts.
      expect(screen.getByText("Added as Backup A")).toBeTruthy();
      expect(screen.getByText("In use: mounted at /media/usb")).toBeTruthy();
      expect(screen.getByText("Holds the system")).toBeTruthy();
      expect(screen.getByRole<HTMLInputElement>("radio", { name: /Seagate/ }).disabled).toBe(true);
      expect(screen.getByRole<HTMLInputElement>("radio", { name: /SanDisk/ }).disabled).toBe(true);
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Continue" }).disabled).toBe(true);

      fireEvent.click(wd);
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));

      await waitFor(() => expect(router.state.location.search).toBe("?busId=2-1"));
      expect(await screen.findByRole("button", { name: "Wipe disk…" })).toBeTruthy();
      // The page's description, and what Pick a disk did on the Timeline.
      expect(screen.getAllByText("WD Elements 25A3 · 4.0 TB")).toHaveLength(2);
      expect(calls.some((call) => call.url === PREP)).toBe(true);
    });

    it("Cancel goes back to Disks, as nothing has changed", async () => {
      mockApi({ ...base, "GET /api/disk-preparations/candidates": json({ candidates: [makeCandidate()] }) });
      const router = renderApp("/disks/prepare");

      expect(await screen.findByText("Nothing has changed on any disk.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(router.state.location.pathname).toBe("/disks"));
    });
  });

  describe("Wipe", () => {
    it("shows the layout, wipes through the typed confirmation and goes on to Partitions", async () => {
      const calls = mockApi({
        ...base,
        [`GET ${PREP}`]: serve(makePreparation()),
        "POST /api/confirmations": json(wipeConfirmation),
        [`POST ${PREP}/wipe`]: serve(wiped()),
      });
      renderApp("/disks/prepare?busId=2-1");

      expect(await screen.findByText("ext4")).toBeTruthy();
      expect(screen.getByText("zfs_member (old-backup)")).toBeTruthy();
      expect(screen.getByText(/isn't a secure erase/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Wipe disk…" }));

      expect(await dialog().findByText("1058:25a3:WX44")).toBeTruthy();
      expect(bodyOf(calls, "/api/confirmations")).toEqual({ operation: "disk.wipe", target: "2-1" });
      await confirmTyped("WD Elements 25A3", "Wipe disk");

      expect(await screen.findByRole("radio", { name: /Whole disk/ })).toBeTruthy();
      expect(bodyOf(calls, `${PREP}/wipe`)).toEqual({
        confirmation: { id: wipeConfirmation.confirmationId, typed: "WD Elements 25A3" },
      });
      expect(steps().getByText("Wiped · 2 partitions and 1 pool removed")).toBeTruthy();
      expect(screen.getByText("The disk stays wiped and empty.")).toBeTruthy();
    });

    it("shows a failed wipe with the host's message, and Try again asks for a fresh confirmation", async () => {
      const calls = mockApi({
        ...base,
        [`GET ${PREP}`]: serve(makePreparation({ activity: { step: "wipe", status: "failed", message: "wipefs: device busy" } })),
        "POST /api/confirmations": json(wipeConfirmation),
      });
      renderApp("/disks/prepare?busId=2-1");

      expect(await screen.findByText("wipefs: device busy")).toBeTruthy();
      expect(steps().getByText("Failed")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await dialog().findByText("1058:25a3:WX44")).toBeTruthy();
      expect(calls.filter((call) => call.url === "/api/confirmations")).toHaveLength(1);
    });

    it("shows the helper's steps while the wipe runs", async () => {
      mockApi({ ...base, [`GET ${PREP}`]: serve(makePreparation({ activity: { step: "wipe", status: "running", message: null } })) });
      renderApp("/disks/prepare?busId=2-1");

      expect(await screen.findByText("Wiping the disk…")).toBeTruthy();
      expect(screen.getByText("Clearing ZFS labels")).toBeTruthy();
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "Wipe disk…" }).disabled).toBe(true);
    });
  });

  describe("Partitions", () => {
    it("rounds a size down to whole MiB", () => {
      expect(partitionBytes({ amount: "1.5", unit: "TB" })).toBe(1_499_999_502_336);
      expect(partitionBytes({ amount: "0", unit: "GB" })).toBeNull();
      expect(partitionBytes({ amount: "0.0000001", unit: "GB" })).toBeNull();
    });

    it("writes Whole disk without a table", async () => {
      const calls = mockApi({
        ...base,
        [`GET ${PREP}`]: serve(wiped()),
        [`POST ${PREP}/partitions`]: serve(
          atPools({ wholeDisk: true, partitions: [], pools: [makePreparationPool({ partition: "whole", sizeBytes: 4e12 })] }),
        ),
      });
      renderApp("/disks/prepare?busId=2-1");

      fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
      expect(await screen.findByRole("textbox", { name: "Pool name for Whole disk" })).toBeTruthy();
      expect(bodyOf(calls, `${PREP}/partitions`)).toEqual({ layout: "whole" });
      expect(steps().getByText("Whole disk")).toBeTruthy();
    });

    it("writes the sizes typed, rounded to whole MiB, with the rest of the disk last, and draws the disk's layout", async () => {
      const calls = mockApi({ ...base, [`GET ${PREP}`]: serve(wiped()), [`POST ${PREP}/partitions`]: serve(atPools()) });
      renderApp("/disks/prepare?busId=2-1");

      fireEvent.click(await screen.findByRole("radio", { name: /Several partitions/ }));
      expect(screen.getByText("Rest of the disk")).toBeTruthy();
      expect(screen.getByText("Sizes are rounded down to whole MiB.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Add partition" }));
      const sizes = screen.getAllByRole("textbox", { name: /Partition \d/ });
      expect(sizes).toHaveLength(2);
      fireEvent.change(sizes[0] ?? document.body, { target: { value: "1" } });
      fireEvent.change(sizes[1] ?? document.body, { target: { value: "500" } });
      fireEvent.change(screen.getAllByRole("combobox", { name: /unit/ })[1] ?? document.body, { target: { value: "GB" } });
      const layout = screen.getByRole("img", {
        name: "Disk layout: Partition 1, 1 TB; Partition 2, 500 GB; Partition 3 · rest of the disk, 2.5 TB",
      });
      expect([...layout.children].map((segment) => segment.getAttribute("data-category"))).toEqual(["1", "2", "3"]);

      fireEvent.click(screen.getByRole("button", { name: "Write partitions" }));
      await screen.findByRole("textbox", { name: "Pool name for Partition 1" });
      expect(bodyOf(calls, `${PREP}/partitions`)).toEqual({
        partitions: [{ sizeBytes: 999_999_668_224 }, { sizeBytes: 499_999_834_112 }, { sizeBytes: "rest" }],
      });
    });

    it("refuses an empty size and sizes over the disk's size", async () => {
      const calls = mockApi({ ...base, [`GET ${PREP}`]: serve(wiped()) });
      renderApp("/disks/prepare?busId=2-1");

      fireEvent.click(await screen.findByRole("radio", { name: /Several partitions/ }));
      fireEvent.click(screen.getByRole("button", { name: "Write partitions" }));
      expect(screen.getByText("Enter a size above 0.")).toBeTruthy();

      expect(screen.getByRole("img", { name: "Disk layout: Partition 2 · rest of the disk, 4 TB" })).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox", { name: "Partition 1" }), { target: { value: "5" } });
      expect(screen.getByText(/nothing is left for the rest of the disk/)).toBeTruthy();
      expect(screen.getByRole("img", { name: "Disk layout: Partition 1, 5 TB" })).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Write partitions" }));
      expect(calls.some((call) => call.method === "POST")).toBe(false);
    });

    it("adds up to 16 partitions", async () => {
      mockApi({ ...base, [`GET ${PREP}`]: serve(wiped()) });
      renderApp("/disks/prepare?busId=2-1");

      fireEvent.click(await screen.findByRole("radio", { name: /Several partitions/ }));
      const add = screen.getByRole<HTMLButtonElement>("button", { name: "Add partition" });
      for (let count = 2; count < 16; count += 1) fireEvent.click(add);
      expect(screen.getByText("Partition 16")).toBeTruthy();
      expect(add.disabled).toBe(true);
      fireEvent.click(screen.getByRole("button", { name: "Remove partition 1" }));
      expect(add.disabled).toBe(false);
    });

    it("shows a failure with the host's message and tries again", async () => {
      let tries = 0;
      mockApi({
        ...base,
        [`GET ${PREP}`]: serve(wiped()),
        [`POST ${PREP}/partitions`]: () => {
          tries += 1;
          return Response.json({ code: "partitions-failed", message: "sgdisk: could not write" }, { status: 502 });
        },
      });
      renderApp("/disks/prepare?busId=2-1");

      fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
      expect(await screen.findByText("sgdisk: could not write")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(tries).toBe(2));
    });
  });

  describe("Pools", () => {
    it("checks each name as it is typed against the ZFS rules, the host's pools and the other rows", async () => {
      const calls = mockApi({ ...base, [`GET ${PREP}`]: serve(atPools()) });
      renderApp("/disks/prepare?busId=2-1");

      const first = await screen.findByRole("textbox", { name: "Pool name for Partition 1" });
      const second = screen.getByRole("textbox", { name: "Pool name for Partition 2" });
      expect(screen.getAllByText("Single")).toHaveLength(2);
      expect(screen.queryByText("Waiting")).toBeNull();

      fireEvent.change(first, { target: { value: "1media" } });
      expect(screen.getByText("Start with a letter, then use letters, digits, _ . : and - only.")).toBeTruthy();
      fireEvent.change(first, { target: { value: "mirror2" } });
      expect(screen.getByText("ZFS keeps this name for itself. Choose another.")).toBeTruthy();
      fireEvent.change(first, { target: { value: "tank" } });
      expect(screen.getByText("A pool called tank is already on this host.")).toBeTruthy();
      fireEvent.change(first, { target: { value: "media" } });
      fireEvent.change(second, { target: { value: "media" } });
      expect(screen.getAllByText("Another pool here has this name.")).toHaveLength(2);

      fireEvent.click(screen.getByRole("button", { name: "Create pools" }));
      expect(calls.some((call) => call.method === "POST")).toBe(false);
    });

    it("shows the pool defaults as text", async () => {
      mockApi({ ...base, [`GET ${PREP}`]: serve(atPools()) });
      renderApp("/disks/prepare?busId=2-1");

      fireEvent.click(await screen.findByText("Pool defaults"));
      expect(screen.getByText(/ashift 12 \(4K sectors\), lz4 compression and access time off/)).toBeTruthy();
    });

    it("creates the pools, shows each row's status, and Try again sends only the failed ones", async () => {
      let answer = atPools({
        pools: [
          created(1, "media"),
          makePreparationPool({
            partition: 2,
            sizeBytes: 3e12,
            name: "vm-store",
            status: "failed",
            message: "cannot create 'vm-store': I/O error",
          }),
        ],
        createdPools: [{ name: "media", guid: "100" }],
      });
      const calls = mockApi({ ...base, [`GET ${PREP}`]: serve(atPools()), [`POST ${PREP}/pools`]: () => Response.json(answer) });
      renderApp("/disks/prepare?busId=2-1");

      fireEvent.change(await screen.findByRole("textbox", { name: "Pool name for Partition 1" }), { target: { value: " media " } });
      fireEvent.change(screen.getByRole("textbox", { name: "Pool name for Partition 2" }), { target: { value: "vm-store" } });
      fireEvent.click(screen.getByRole("button", { name: "Create pools" }));

      expect(await screen.findByText("cannot create 'vm-store': I/O error")).toBeTruthy();
      expect(bodyOf(calls, `${PREP}/pools`)).toEqual({
        pools: [
          { partition: 1, name: "media" },
          { partition: 2, name: "vm-store" },
        ],
      });
      expect(screen.getByText("Created")).toBeTruthy();
      expect(screen.getAllByText("Failed").length).toBeGreaterThan(0);
      expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Pool name for Partition 1" }).readOnly).toBe(true);

      answer = atPools({
        step: "add",
        pools: [created(1, "media"), created(2, "vm-store")],
        createdPools: [
          { name: "media", guid: "100" },
          { name: "vm-store", guid: "200" },
        ],
      });
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(await screen.findByRole("textbox", { name: /Label/ })).toBeTruthy();
      expect(bodyOf(calls, `${PREP}/pools`)).toEqual({ pools: [{ partition: 2, name: "vm-store" }] });
      expect(steps().getByText("2 pools created")).toBeTruthy();
    });

    it("follows the rows from the disk.preparation events", async () => {
      mockApi({
        ...base,
        [`GET ${PREP}`]: serve(
          atPools({
            activity: { step: "pools", status: "running", message: null },
            pools: [
              makePreparationPool({ partition: 1, name: "media", status: "creating" }),
              makePreparationPool({ partition: 2, name: "vm", status: "waiting" }),
            ],
          }),
        ),
      });
      renderApp("/disks/prepare?busId=2-1");

      expect(await screen.findByText("Creating")).toBeTruthy();
      const next = atPools({
        activity: { step: "pools", status: "running", message: null },
        pools: [created(1, "media"), makePreparationPool({ partition: 2, name: "vm", status: "creating" })],
      });
      act(() => MockEventSource.at("/api/disks/events").emit("disk.preparation", { type: "disk.preparation", preparation: next }));
      expect(await screen.findByText("Created")).toBeTruthy();
    });

    it("Back after Whole disk goes to Partitions again without a wipe, as nothing was written", async () => {
      const calls = mockApi({
        ...base,
        [`GET ${PREP}`]: serve(
          atPools({ wholeDisk: true, partitions: [], pools: [makePreparationPool({ partition: "whole", sizeBytes: 4e12 })] }),
        ),
        [`POST ${PREP}/partitions/back`]: serve(wiped()),
      });
      renderApp("/disks/prepare?busId=2-1");

      await screen.findByRole("textbox", { name: "Pool name for Whole disk" });
      fireEvent.click(screen.getByRole("button", { name: "Back" }));

      expect(await screen.findByRole("radio", { name: /Whole disk/ })).toBeTruthy();
      expect(bodyOf(calls, `${PREP}/partitions/back`)).toEqual({});
      expect(calls.some((call) => call.url === "/api/confirmations" || call.url === `${PREP}/wipe`)).toBe(false);
    });

    it("Back after writing partitions wipes the disk through the typed confirmation, then shows Partitions", async () => {
      const calls = mockApi({
        ...base,
        [`GET ${PREP}`]: serve(atPools()),
        "POST /api/confirmations": json(wipeConfirmation),
        [`POST ${PREP}/wipe`]: serve(wiped()),
      });
      renderApp("/disks/prepare?busId=2-1");

      await screen.findByRole("textbox", { name: "Pool name for Partition 1" });
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(await dialog().findByText(/going back to Partitions wipes it again/)).toBeTruthy();
      await confirmTyped("WD Elements 25A3", "Wipe disk");

      expect(await screen.findByRole("radio", { name: /Whole disk/ })).toBeTruthy();
      expect(bodyOf(calls, `${PREP}/wipe`)).toEqual({ confirmation: { id: wipeConfirmation.confirmationId, typed: "WD Elements 25A3" } });
      expect(calls.some((call) => call.url === `${PREP}/partitions/back`)).toBe(false);
    });

    it("offers no Back once a pool is created", async () => {
      mockApi({
        ...base,
        [`GET ${PREP}`]: serve(
          atPools({ pools: [created(1, "media"), makePreparationPool({ partition: 2 })], createdPools: [{ name: "media", guid: "100" }] }),
        ),
      });
      renderApp("/disks/prepare?busId=2-1");

      await screen.findByRole("textbox", { name: "Pool name for Partition 2" });
      expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    });
  });

  describe("Back out", () => {
    it("after pools are created destroys them through the typed confirmation, then leaves", async () => {
      const prep = atPools({
        step: "add",
        pools: [created(1, "media"), created(2, "vm-store")],
        createdPools: [
          { name: "media", guid: "100" },
          { name: "vm-store", guid: "200" },
        ],
      });
      let destroyed = 0;
      const calls = mockApi({
        ...base,
        [`GET ${PREP}`]: serve(prep),
        "POST /api/confirmations": () =>
          Response.json(destroyConfirmation(calls.at(-1)?.body?.includes("vm-store") === true ? "vm-store" : "media")),
        [`POST ${PREP}/pools/destroy`]: () => {
          destroyed += 1;
          return Response.json(
            destroyed === 1 ? { ...prep, createdPools: [{ name: "vm-store", guid: "200" }] } : { ...prep, createdPools: [] },
          );
        },
      });
      const router = renderApp("/disks/prepare?busId=2-1");

      expect(await screen.findByText(/Cancel destroys the new pools first/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(await dialog().findByText("1 dataset, 0 zvols, 0 snapshots")).toBeTruthy();
      await confirmTyped("media", "Destroy pool");
      await waitFor(() => expect(bodyOf(calls, `${PREP}/pools/destroy`)).toMatchObject({ pool: "media" }));

      await waitFor(() => expect(bodyOf(calls, "/api/confirmations")).toEqual({ operation: "pool.destroy", target: "vm-store" }));
      await confirmTyped("vm-store", "Destroy pool");
      await waitFor(() => expect(router.state.location.pathname).toBe("/disks"));
      expect(bodyOf(calls, `${PREP}/pools/destroy`)).toMatchObject({ pool: "vm-store" });
      expect(screen.queryByText("Leave Prepare a disk?")).toBeNull();
    });

    it("before any pool, Cancel leaves at once and says what stays", async () => {
      mockApi({ ...base, [`GET ${PREP}`]: serve(atPools()) });
      const router = renderApp("/disks/prepare?busId=2-1");

      expect(await screen.findByText("The disk keeps its partition table; the next Prepare wipes it again.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(router.state.location.pathname).toBe("/disks"));
    });
  });

  describe("Add disk", () => {
    it("adds the disk with its label and shows it added from the events", async () => {
      const prep = atPools({
        step: "add",
        pools: [created(1, "media"), created(2, "vm-store")],
        createdPools: [
          { name: "media", guid: "100" },
          { name: "vm-store", guid: "200" },
        ],
      });
      const calls = mockApi({
        ...base,
        [`GET ${PREP}`]: serve(prep),
        [`POST ${PREP}/add`]: json({ ...prep, addition: makeAddition({ busId: "2-1", label: "Backup D", step: null }) }, 202),
      });
      renderApp("/disks/prepare?busId=2-1");

      const what = within(await screen.findByRole("region", { name: "What is added" }));
      expect(what.getByText("media")).toBeTruthy();
      expect(what.getByText(/Partition 2 · 3\.0 TB/)).toBeTruthy();
      fireEvent.change(screen.getByRole("textbox", { name: /Label/ }), { target: { value: " Backup D " } });
      fireEvent.click(screen.getByRole("button", { name: "Add disk" }));
      expect(await screen.findByText("Adding the disk…")).toBeTruthy();
      expect(bodyOf(calls, `${PREP}/add`)).toEqual({ label: "Backup D" });

      const done = {
        ...prep,
        createdPools: [],
        addition: makeAddition({ busId: "2-1", label: "Backup D", status: "added", step: null, diskId: "d9", pools: [] }),
      };
      done.addition.pools = [
        {
          name: "media",
          guid: "100",
          layout: "single",
          wholeDisk: false,
          partitionUuid: "b1",
          partitionNumber: 1,
          mirroredWith: null,
          otherDiskNotAdded: false,
        },
        {
          name: "vm-store",
          guid: "200",
          layout: "single",
          wholeDisk: false,
          partitionUuid: "b2",
          partitionNumber: 2,
          mirroredWith: null,
          otherDiskNotAdded: false,
        },
      ];
      act(() => MockEventSource.at("/api/disks/events").emit("disk.preparation", { type: "disk.preparation", preparation: done }));
      expect(await screen.findByText("Backup D is added with 2 pools.")).toBeTruthy();
      expect(screen.getByRole("link", { name: "Open disk" }).getAttribute("href")).toBe("/disks/d9");
      expect(screen.getByRole("link", { name: "Create sync job" }).getAttribute("href")).toBe("/jobs/new?diskId=d9");
      expect(steps().getByText("Added as Backup D")).toBeTruthy();
    });

    it("shows a refusal with Try again", async () => {
      mockApi({
        ...base,
        [`GET ${PREP}`]: serve(
          atPools({
            step: "add",
            pools: [created(1, "media")],
            addition: makeAddition({
              busId: "2-1",
              label: "Backup D",
              status: "refused",
              step: null,
              refusal: { code: "pool-already-added", message: "The pool media is already added on Backup B." },
            }),
          }),
        ),
      });
      renderApp("/disks/prepare?busId=2-1");

      expect(await screen.findByText("The pool media is already added on Backup B.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(steps().getByText("Failed")).toBeTruthy();
    });
  });

  describe("States", () => {
    it("Start again before any pool goes back to Wipe with the same disk", async () => {
      mockApi({ ...base, [`GET ${PREP}`]: serve(wiped({ startAgain: true, beingPrepared: false })) });
      renderApp("/disks/prepare?busId=2-1");

      expect(await screen.findByText(/no longer knows this disk is being prepared/)).toBeTruthy();
      expect(screen.getByText(/nearly empty/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Start again" }));
      expect(await screen.findByRole("button", { name: "Wipe disk…" })).toBeTruthy();
    });

    it("Start again once pools are created offers Go on to Add disk, with no Cancel", async () => {
      mockApi({
        ...base,
        [`GET ${PREP}`]: serve(
          atPools({
            startAgain: true,
            beingPrepared: false,
            pools: [created(1, "media"), makePreparationPool({ partition: 2 })],
            createdPools: [{ name: "media", guid: "100" }],
          }),
        ),
      });
      renderApp("/disks/prepare?busId=2-1");

      expect(await screen.findByText(/can't be wiped while they are imported/)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Go on to Add disk" }));
      expect(await screen.findByRole("textbox", { name: /Label/ })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    });

    it("Disk gone offers Pick another disk", async () => {
      const router = (() => {
        mockApi({
          ...base,
          [`GET ${PREP}`]: serve(wiped({ diskGone: true, disk: null })),
          "GET /api/disk-preparations/candidates": json({ candidates: [] }),
        });
        return renderApp("/disks/prepare?busId=2-1");
      })();

      expect(await screen.findByText("The disk is gone")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Pick another disk" }));
      expect(await screen.findByText("No USB disk found")).toBeTruthy();
      expect(router.state.location.search).toBe("");
    });

    it("asks before leaving mid-flow, and stays or leaves", async () => {
      mockApi({ ...base, [`GET ${PREP}`]: serve(wiped()) });
      const router = renderApp("/disks/prepare?busId=2-1");
      await screen.findByRole("radio", { name: /Whole disk/ });

      await act(() => router.navigate("/"));
      expect(await screen.findByText("Leave Prepare a disk?")).toBeTruthy();
      expect(screen.getByText(/keeps what was done so far and isn't added/)).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Stay" }));
      await waitFor(() => expect(screen.queryByText("Leave Prepare a disk?")).toBeNull());
      expect(router.state.location.pathname).toBe("/disks/prepare");

      await act(() => router.navigate("/"));
      fireEvent.click(await screen.findByRole("button", { name: "Leave" }));
      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    });

    it("doesn't ask before leaving when nothing has changed", async () => {
      mockApi({ ...base, [`GET ${PREP}`]: serve(makePreparation()) });
      const router = renderApp("/disks/prepare?busId=2-1");
      await screen.findByRole("button", { name: "Wipe disk…" });

      await act(() => router.navigate("/"));
      await waitFor(() => expect(router.state.location.pathname).toBe("/"));
    });

    it("shows a disk that can't be read with Try again and Pick another disk", async () => {
      mockApi({ ...base, [`GET ${PREP}`]: json({ code: "target-system", message: "This disk holds the system." }, 409) });
      renderApp("/disks/prepare?busId=2-1");

      expect(await screen.findByText("This disk holds the system.")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Pick another disk" })).toBeTruthy();
    });
  });
});
