import { FakeUsbPort, FakeZfsHost } from "@notlost/host/fakes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HelperClient } from "../../helper/index.ts";
import { importedPool, PresenceTracker } from "./presence.ts";
import { createFakeHelperClient } from "./testing.ts";

const INTERVAL_MS = 5000;
const LATENCY_MS = 100;

let zfsHost: FakeZfsHost;
let helper: HelperClient;
let tracker: PresenceTracker;

beforeEach(() => {
  vi.useFakeTimers();
  zfsHost = new FakeZfsHost();
  zfsHost.addPool({ name: "tank", guid: "1001", imported: true, heldElsewhere: false, devices: ["sdb"], datasets: [] });
  const client = createFakeHelperClient({ usb: new FakeUsbPort(), zfsHost });
  // The host is read when the call is made and answered a little later, as the real helper does.
  helper = {
    ...client,
    call: async (operation, args) => {
      const result = await client.call(operation, args);
      await new Promise((resolve) => setTimeout(resolve, LATENCY_MS));
      return result;
    },
  };
  tracker = new PresenceTracker(helper, INTERVAL_MS, () => undefined);
});

afterEach(() => {
  tracker.stop();
  vi.useRealTimers();
});

const importedNames = (): string[] => tracker.snapshot?.imported.map((pool) => pool.name) ?? [];

describe("the presence tracker", () => {
  it("answers a refresh with a pass that read the host after it was asked", async () => {
    const first = tracker.start();
    await vi.advanceTimersByTimeAsync(LATENCY_MS);
    await first;
    expect(importedNames()).toEqual(["tank"]);

    // A background pass reads the host, then an operation exports the pool before that pass answers.
    await vi.advanceTimersByTimeAsync(INTERVAL_MS - LATENCY_MS + 1);
    await zfsHost.fileSystem.exportPool("tank");
    const refreshed = tracker.refresh();
    await vi.advanceTimersByTimeAsync(LATENCY_MS * 2);
    await refreshed;

    expect(importedNames()).toEqual([]);
  });

  it("shares one queued pass between callers", async () => {
    const first = tracker.start();
    const calls = vi.spyOn(helper, "call");
    const one = tracker.refresh();
    const two = tracker.refresh();
    await vi.advanceTimersByTimeAsync(LATENCY_MS * 2);
    await Promise.all([first, one, two]);

    // One pass after the first: `usb.list` and `pool.listImported` once each.
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it("finds an imported Pool by its GUID, never its name", async () => {
    const first = tracker.start();
    await vi.advanceTimersByTimeAsync(LATENCY_MS);
    await first;

    expect(importedPool(tracker.snapshot, "1001")).toMatchObject({ name: "tank", layout: "single" });
    expect(importedPool(tracker.snapshot, "tank")).toBeUndefined();
    expect(importedPool(null, "1001")).toBeUndefined();
  });
});
