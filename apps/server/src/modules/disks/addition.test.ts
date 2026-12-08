import type { DiskAddition } from "@notlost/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiskHarness } from "./test-kit.ts";

let h: DiskHarness;

const tick = async (milliseconds: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(milliseconds);
};

beforeEach(() => {
  vi.useFakeTimers();
  h = new DiskHarness();
});

afterEach(() => {
  h.disks.close();
  vi.useRealTimers();
});

/** A disk on the host that is not added yet. */
const plug = (seed: Parameters<DiskHarness["add"]>[0] = {}) => h.add({ known: false, ...seed });

async function startAndFollow(busId: string, label = "Photos"): Promise<{ additionId: string; steps: DiskAddition[] }> {
  await h.disks.ready;
  const steps: DiskAddition[] = [];
  h.disks.onAdditionChange((addition) => steps.push(addition));
  const additionId = await h.disks.startAddition({ busId, label });
  return { additionId, steps };
}

describe("adding a disk", () => {
  it("binds the disk, finds its pool, saves it and unbinds the disk again", async () => {
    const device = plug({ serial: "S1", poolName: "tank", guid: "4242", blockDevices: ["sdc"] });
    const changed: string[] = [];
    await h.disks.ready;
    h.disks.onStateChange((state) => changed.push(state.diskId));
    const { additionId, steps } = await startAndFollow(device.busId, "  Photos ");
    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "running", label: "Photos", busId: device.busId });

    await tick(0);
    await tick(2000);

    const addition = h.disks.getAddition(additionId);
    expect(addition).toMatchObject({ status: "found", step: null, poolName: "tank", poolGuid: "4242", refusal: null });
    expect(steps.map((step) => step.step)).toEqual([null, "powering-on", "waiting-for-pool", "finding-pool", null]);
    const diskId = addition?.diskId ?? "";
    expect(h.row(diskId)).toMatchObject({
      label: "Photos",
      usbVendor: "0781",
      usbProduct: "5583",
      usbSerial: "S1",
      usbPort: device.busId,
      usbModel: "Fake Disk",
      sizeBytes: 1_000_000_000_000,
      sleepWhenIdle: true,
      spinDownOnSleep: true,
    });
    // One Single Pool, with its member on the Disk read from the host (devices 0006).
    const [pool] = h.disks.get(diskId)?.pools ?? [];
    expect(pool).toMatchObject({ name: "tank", guid: "4242", layout: "single", state: "not-imported" });
    expect(h.members(pool?.id ?? "")).toEqual([
      { poolId: pool?.id, diskId, vdevGuid: expect.any(String), partitionUuid: null, wholeDisk: true, missingSince: null },
    ]);
    expect(await h.usb.status(device.busId)).toBe("unbound");
    expect(changed).toContain(diskId);
    expect(h.disks.state(diskId).power).toBe("asleep");
  });

  it("waits for a slow disk and refuses with no-pool after 90 seconds, unbinding it", async () => {
    const device = plug({ poolPresent: false });
    const { additionId } = await startAndFollow(device.busId);

    await tick(88_000);
    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "running", step: "waiting-for-pool" });
    await tick(2000);

    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "refused", refusal: { code: "no-pool" } });
    expect(await h.usb.status(device.busId)).toBe("unbound");
    expect(h.disks.list()).toEqual([]);
  });

  it("refuses a disk with more than one pool", async () => {
    const device = plug({ poolName: "one", guid: "1", blockDevices: ["sdb"] });
    h.zfsHost.addPool({ name: "two", guid: "2", devices: ["sdb"] });
    const { additionId } = await startAndFollow(device.busId);

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "refused", refusal: { code: "several-pools" } });
    expect(await h.usb.status(device.busId)).toBe("unbound");
  });

  it("refuses a pool that is already added under another disk", async () => {
    h.add({ guid: "777", label: "Existing" });
    const device = plug({ guid: "777", serial: "OTHER" });
    const { additionId } = await startAndFollow(device.busId);

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "refused", refusal: { code: "already-added" } });
    expect(await h.usb.status(device.busId)).toBe("unbound");
  });

  it("leaves a disk bound when it was bound, and finds an imported pool", async () => {
    const device = plug({ imported: true, datasets: [{ name: "data" }] });
    const { additionId } = await startAndFollow(device.busId);

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "found" });
    expect(h.client.callsTo("usb.bind")).toEqual([]);
    expect(h.client.callsTo("usb.unbind")).toEqual([]);
    expect(await h.usb.status(device.busId)).toBe("bound");
  });

  it("adds the disk when its pool is the expected one", async () => {
    const device = plug({ poolName: "tank" });
    await h.disks.ready;
    const additionId = await h.disks.startAddition({ busId: device.busId, label: "Photos", expectedPoolName: "tank" });

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "found", poolName: "tank" });
  });

  it("refuses with pool-mismatch when the pool is another one, saving nothing and unbinding the disk", async () => {
    const device = plug({ poolName: "other" });
    await h.disks.ready;
    const additionId = await h.disks.startAddition({ busId: device.busId, label: "Photos", expectedPoolName: "tank" });

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({
      status: "refused",
      refusal: { code: "pool-mismatch", message: "The pool on this disk is other, not tank." },
    });
    expect(h.disks.list()).toEqual([]);
    expect(await h.usb.status(device.busId)).toBe("unbound");
  });

  it("unbinds the disk again when the helper fails after it bound it", async () => {
    const device = plug();
    h.client.failNext("pool.listImportable", new Error("boom"));
    const { additionId } = await startAndFollow(device.busId);

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "refused", refusal: { code: "failed", message: "boom" } });
    expect(await h.usb.status(device.busId)).toBe("unbound");
  });

  it("refuses a pool of another layout and saves nothing", async () => {
    const device = plug({ hostLayout: "other" });
    const { additionId } = await startAndFollow(device.busId);

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "refused", refusal: { code: "failed" } });
    expect(h.disks.list()).toEqual([]);
    expect(h.disks.listPools()).toEqual([]);
  });
});

describe("refusing to start an addition", () => {
  it("checks the label", async () => {
    const device = plug();
    h.add({ label: "Photos" });
    await h.disks.ready;

    await expect(h.disks.startAddition({ busId: device.busId, label: "   " })).rejects.toMatchObject({ code: "label-missing" });
    await expect(h.disks.startAddition({ busId: device.busId, label: "x".repeat(61) })).rejects.toMatchObject({ code: "label-missing" });
    await expect(h.disks.startAddition({ busId: device.busId, label: " photos " })).rejects.toMatchObject({ code: "label-in-use" });
    expect(h.client.callsTo("usb.bind")).toEqual([]);
  });

  it("needs the USB disk to be listed", async () => {
    await h.disks.ready;

    await expect(h.disks.startAddition({ busId: "9-9", label: "Photos" })).rejects.toMatchObject({ code: "not-listed" });
  });

  it("refuses a disk that is added: by fingerprint, and by port when it has no serial", async () => {
    const serial = h.add({ serial: "S1" });
    const serialless = h.add({ serial: "" });
    h.usb.addDevice({ busId: "5-5", vendor: "0781", product: "5583", serial: "" });
    await h.disks.ready;

    await expect(h.disks.startAddition({ busId: serial.busId, label: "New" })).rejects.toMatchObject({ code: "already-added" });
    await expect(h.disks.startAddition({ busId: serialless.busId, label: "New" })).rejects.toMatchObject({ code: "already-added" });
    await expect(h.disks.startAddition({ busId: "5-5", label: "New" })).resolves.toEqual(expect.any(String));
  });

  it("is unavailable without the helper", async () => {
    await h.disks.ready;
    h.client.setUnavailable(true);

    await expect(h.disks.startAddition({ busId: "2-1", label: "Photos" })).rejects.toMatchObject({ code: "helper-unavailable" });
  });
});
