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

/** Two members on partitions 2 and 3 of the same disk, each with its own pool. */
const partition = (disk: string, number: number) => ({
  vdevGuid: String(9000 + number),
  disk,
  partitionUuid: `part-${number}`,
  partitionNumber: number,
  wholeDisk: false,
});

/** A side of a two-way mirror, the whole disk. */
const mirrorSide = (disk: string, vdevGuid: string) => ({ vdevGuid, disk, partitionUuid: null, partitionNumber: null, wholeDisk: true });

const wholeDiskPool = { wholeDisk: true, partitionUuid: null, partitionNumber: null };

/** How a Single Pool on partition `number` is listed. */
const singleOn = (number: number) => ({
  layout: "single",
  wholeDisk: false,
  partitionUuid: `part-${number}`,
  partitionNumber: number,
  mirroredWith: null,
  otherDiskNotAdded: false,
});

/** A Pool view's member, as saved from the host's member. */
const memberView = (diskId: string, diskLabel: string, { disk: _disk, ...member }: ReturnType<typeof partition>) => ({
  diskId,
  diskLabel,
  ...member,
  missingSince: null,
});

describe("adding a disk", () => {
  it("binds the disk, lists its pool without saving anything, and unbinds the disk again", async () => {
    const device = plug({ serial: "S1", poolName: "tank", guid: "4242", blockDevices: ["sdc"] });
    const { additionId, steps } = await startAndFollow(device.busId, "  Photos ");
    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "running", label: "Photos", busId: device.busId, pools: [] });

    await tick(0);
    await tick(2000);

    expect(h.disks.getAddition(additionId)).toEqual({
      additionId,
      busId: device.busId,
      label: "Photos",
      status: "found",
      step: null,
      diskId: null,
      pools: [
        {
          name: "tank",
          guid: "4242",
          layout: "single",
          wholeDisk: true,
          partitionUuid: null,
          partitionNumber: null,
          mirroredWith: null,
          otherDiskNotAdded: false,
        },
      ],
      refusal: null,
    });
    expect(steps.map((step) => step.step)).toEqual([null, "powering-on", "waiting-for-pool", "finding-pool", null]);
    expect(h.disks.list()).toEqual([]);
    expect(h.disks.listPools()).toEqual([]);
    expect(await h.usb.status(device.busId)).toBe("unbound");
  });

  it("saves the Disk with its Pool and member once confirmed, leaving it asleep", async () => {
    const device = plug({ serial: "S1", poolName: "tank", guid: "4242", blockDevices: ["sdc"] });
    const changed: string[] = [];
    await h.disks.ready;
    h.disks.onStateChange((state) => changed.push(state.diskId));
    const { additionId } = await startAndFollow(device.busId, "Photos");
    await tick(0);

    await h.disks.confirmAddition(additionId);

    const addition = h.disks.getAddition(additionId);
    expect(addition).toMatchObject({ status: "added", step: null, refusal: null, diskId: expect.any(String) });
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
    const [pool] = h.disks.get(diskId)?.pools ?? [];
    expect(pool).toMatchObject({ name: "tank", guid: "4242", layout: "single", state: "not-imported" });
    expect(h.members(pool?.id ?? "")).toEqual([
      {
        poolId: pool?.id,
        diskId,
        vdevGuid: expect.any(String),
        partitionUuid: null,
        partitionNumber: null,
        wholeDisk: true,
        missingSince: null,
      },
    ]);
    expect(changed).toContain(diskId);
    expect(h.disks.state(diskId).power).toBe("asleep");
    expect(h.client.callsTo("usb.bind")).toHaveLength(1);
  });

  it("lists every pool on the disk, each with its partition, and saves them all on one Disk once confirmed", async () => {
    const device = plug({ poolName: "tank", guid: "1", blockDevices: ["sdb"], hostMembers: [partition("sdb", 2)] });
    h.zfsHost.addPool({ name: "archive", guid: "2", devices: ["sdb"], members: [partition("sdb", 3)] });
    const { additionId } = await startAndFollow(device.busId);
    await tick(0);

    expect(h.disks.getAddition(additionId)?.pools).toEqual([
      { ...singleOn(3), name: "archive", guid: "2" },
      { ...singleOn(2), name: "tank", guid: "1" },
    ]);
    expect(h.disks.listPools()).toEqual([]);

    await h.disks.confirmAddition(additionId);

    const diskId = h.disks.getAddition(additionId)?.diskId ?? "";
    const pools = h.disks.get(diskId)?.pools ?? [];
    expect(pools.map((pool) => [pool.name, pool.members])).toEqual([
      ["archive", [{ ...memberView(diskId, "Photos", partition("sdb", 3)) }]],
      ["tank", [{ ...memberView(diskId, "Photos", partition("sdb", 2)) }]],
    ]);
    expect(h.disks.list()).toHaveLength(1);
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

  it("refuses with unsupported-layout, naming the pool, when one pool on the disk isn't Single", async () => {
    const device = plug({ poolName: "tank", blockDevices: ["sdb"], hostMembers: [partition("sdb", 2)] });
    h.zfsHost.addPool({ name: "striped", devices: ["sdb"], members: [partition("sdb", 3)], layout: "other" });
    const { additionId } = await startAndFollow(device.busId);

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({
      status: "refused",
      pools: [],
      refusal: { code: "unsupported-layout", message: expect.stringMatching(/^Pool striped /) },
    });
    expect(h.disks.list()).toEqual([]);
    expect(await h.usb.status(device.busId)).toBe("unbound");
  });

  it("refuses a mirror with both sides on the disk, or a wider mirror, with unsupported-layout", async () => {
    const device = plug({ poolName: "twice", blockDevices: ["sdb"], hostMembers: [partition("sdb", 2), partition("sdb", 3)] });
    const { additionId } = await startAndFollow(device.busId);

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({
      status: "refused",
      refusal: { code: "unsupported-layout", message: expect.stringMatching(/^Pool twice /) },
    });
    expect(h.disks.listPools()).toEqual([]);
  });

  describe("a two-way Mirror Pool", () => {
    const sideA = mirrorSide("sdb", "8101");
    const sideB = mirrorSide("sdc", "8102");
    const seedMirror = (): void => {
      h.zfsHost.addPool({ name: "mirrored", guid: "5150", devices: ["sdb", "sdc"], members: [sideA, sideB] });
    };

    it("saves its other side on no Disk, known by its vdev GUID, with pool-incomplete", async () => {
      seedMirror();
      const device = plug({ poolPresent: false, blockDevices: ["sdb"] });
      const { additionId } = await startAndFollow(device.busId);
      await tick(0);

      expect(h.disks.getAddition(additionId)?.pools).toEqual([
        { ...wholeDiskPool, name: "mirrored", guid: "5150", layout: "mirror", mirroredWith: null, otherDiskNotAdded: true },
      ]);

      await h.disks.confirmAddition(additionId);

      const diskId = h.disks.getAddition(additionId)?.diskId ?? "";
      const [pool] = h.disks.listPools();
      expect(pool).toMatchObject({ layout: "mirror", problem: { code: "pool-incomplete" } });
      expect(h.members(pool?.id ?? "")).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ diskId, vdevGuid: "8101" }),
          expect.objectContaining({ diskId: null, vdevGuid: "8102", partitionUuid: null, wholeDisk: true }),
        ]),
      );
    });

    it("links the other side once its Disk is added, clearing pool-incomplete", async () => {
      seedMirror();
      const first = plug({ poolPresent: false, blockDevices: ["sdb"], serial: "A" });
      const second = plug({ poolPresent: false, blockDevices: ["sdc"], serial: "B" });
      const { additionId: firstId } = await startAndFollow(first.busId, "Left");
      await tick(0);
      await h.disks.confirmAddition(firstId);
      const firstDiskId = h.disks.getAddition(firstId)?.diskId ?? "";

      const additionId = await h.disks.startAddition({ busId: second.busId, label: "Right" });
      await tick(0);

      expect(h.disks.getAddition(additionId)?.pools).toEqual([
        { ...wholeDiskPool, name: "mirrored", guid: "5150", layout: "mirror", mirroredWith: "Left", otherDiskNotAdded: false },
      ]);

      await h.disks.confirmAddition(additionId);

      const diskId = h.disks.getAddition(additionId)?.diskId ?? "";
      const pools = h.disks.listPools();
      expect(pools).toHaveLength(1);
      expect(pools[0]).toMatchObject({ layout: "mirror", problem: null });
      expect(h.members(pools[0]?.id ?? "").map((member) => [member.diskId, member.vdevGuid])).toEqual(
        expect.arrayContaining([
          [firstDiskId, "8101"],
          [diskId, "8102"],
        ]),
      );
    });

    it("saves an other side the host lists only by its vdev GUID", async () => {
      h.zfsHost.addPool({ name: "mirrored", guid: "5150", devices: ["sdb"], members: [sideA], absentMembers: ["8102"] });
      const device = plug({ poolPresent: false, blockDevices: ["sdb"] });
      const { additionId } = await startAndFollow(device.busId);
      await tick(0);

      expect(h.disks.getAddition(additionId)?.pools).toMatchObject([{ layout: "mirror", otherDiskNotAdded: true }]);
      await h.disks.confirmAddition(additionId);

      const [pool] = h.disks.listPools();
      expect(h.members(pool?.id ?? "")).toEqual(
        expect.arrayContaining([expect.objectContaining({ diskId: null, vdevGuid: "8102", wholeDisk: null })]),
      );
      expect(pool?.problem).toMatchObject({ code: "pool-incomplete" });
    });

    it("refuses a stored Mirror's GUID when no side of it waits for this disk with pool-already-added", async () => {
      seedMirror();
      const first = plug({ poolPresent: false, blockDevices: ["sdb"], serial: "A" });
      const { additionId: firstId } = await startAndFollow(first.busId, "Left");
      await tick(0);
      await h.disks.confirmAddition(firstId);
      const again = plug({ poolPresent: false, blockDevices: ["sdb"], serial: "C" });

      const additionId = await h.disks.startAddition({ busId: again.busId, label: "Copy" });
      await tick(0);

      expect(h.disks.getAddition(additionId)).toMatchObject({ status: "refused", refusal: { code: "pool-already-added" } });
    });
  });

  it("refuses with pool-already-added, naming the Disk that holds the pool", async () => {
    h.add({ guid: "777", poolName: "tank", label: "Existing" });
    const device = plug({ guid: "777", poolName: "tank", serial: "OTHER" });
    const { additionId } = await startAndFollow(device.busId);

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({
      status: "refused",
      refusal: { code: "pool-already-added", message: "Pool tank is already added on Existing." },
    });
    expect(await h.usb.status(device.busId)).toBe("unbound");
  });

  it("checks again at confirm whether a pool was added meanwhile, saving nothing", async () => {
    const device = plug({ guid: "777", poolName: "tank" });
    const { additionId } = await startAndFollow(device.busId);
    await tick(0);
    expect(h.disks.getAddition(additionId)?.status).toBe("found");
    h.add({ guid: "777", poolName: "tank", label: "Meanwhile", plugged: false, poolPresent: false });

    await h.disks.confirmAddition(additionId);

    expect(h.disks.getAddition(additionId)).toMatchObject({
      status: "refused",
      diskId: null,
      refusal: { code: "pool-already-added", message: "Pool tank is already added on Meanwhile." },
    });
    expect(h.disks.list().map((disk) => disk.label)).toEqual(["Meanwhile"]);
  });

  it("checks again at confirm whether the disk was added meanwhile", async () => {
    const device = plug();
    await h.disks.ready;
    const first = await h.disks.startAddition({ busId: device.busId, label: "First" });
    const second = await h.disks.startAddition({ busId: device.busId, label: "Second" });
    await tick(0);

    await h.disks.confirmAddition(first);
    await h.disks.confirmAddition(second);

    expect(h.disks.getAddition(first)?.status).toBe("added");
    expect(h.disks.getAddition(second)).toMatchObject({ status: "refused", refusal: { code: "already-added" } });
    expect(h.disks.list().map((disk) => disk.label)).toEqual(["First"]);
  });

  it("confirms only a found addition, once", async () => {
    const device = plug({ poolPresent: false });
    const { additionId } = await startAndFollow(device.busId);
    await tick(0);

    expect(() => h.disks.confirmAddition(additionId)).toThrow(expect.objectContaining({ code: "not-applicable" }));
    expect(() => h.disks.confirmAddition("nope")).toThrow(expect.objectContaining({ code: "unknown-addition" }));

    device.addPool();
    await tick(2000);
    expect(h.disks.getAddition(additionId)?.status).toBe("found");
    const confirming = h.disks.confirmAddition(additionId);
    expect(() => h.disks.confirmAddition(additionId)).toThrow(expect.objectContaining({ code: "not-applicable" }));
    await confirming;
    expect(() => h.disks.confirmAddition(additionId)).toThrow(expect.objectContaining({ code: "not-applicable" }));
    expect(h.disks.list()).toHaveLength(1);
  });

  it("leaves a disk bound when it was bound, and finds an imported pool", async () => {
    const device = plug({ imported: true, datasets: [{ name: "data" }] });
    const { additionId } = await startAndFollow(device.busId);

    await tick(0);
    await h.disks.confirmAddition(additionId);

    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "added" });
    expect(h.client.callsTo("usb.bind")).toEqual([]);
    expect(h.client.callsTo("usb.unbind")).toEqual([]);
    expect(await h.usb.status(device.busId)).toBe("bound");
  });

  it("unbinds the disk again when the helper fails after it bound it", async () => {
    const device = plug();
    h.client.failNext("pool.listImportable", new Error("boom"));
    const { additionId } = await startAndFollow(device.busId);

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({ status: "refused", refusal: { code: "failed", message: "boom" } });
    expect(await h.usb.status(device.busId)).toBe("unbound");
  });
});

describe("adding a disk for the nas-sync import", () => {
  it("adds the disk with every pool without a confirm when the expected pool is among them", async () => {
    const device = plug({ poolName: "tank", blockDevices: ["sdb"], hostMembers: [partition("sdb", 2)] });
    h.zfsHost.addPool({ name: "archive", guid: "2", devices: ["sdb"], members: [partition("sdb", 3)] });
    await h.disks.ready;
    const statuses: string[] = [];
    h.disks.onAdditionChange((addition) => statuses.push(addition.status));
    const additionId = await h.disks.startAddition({ busId: device.busId, label: "Photos", expectedPoolName: "tank", confirm: true });

    await tick(0);

    const addition = h.disks.getAddition(additionId);
    expect(addition).toMatchObject({ status: "added", diskId: expect.any(String) });
    expect(statuses).not.toContain("found");
    expect(h.disks.get(addition?.diskId ?? "")?.pools.map((pool) => pool.name)).toEqual(["archive", "tank"]);
    expect(await h.usb.status(device.busId)).toBe("unbound");
  });

  it("refuses with pool-mismatch when the expected pool isn't among those found, saving nothing and unbinding the disk", async () => {
    const device = plug({ poolName: "other" });
    await h.disks.ready;
    const additionId = await h.disks.startAddition({ busId: device.busId, label: "Photos", expectedPoolName: "tank", confirm: true });

    await tick(0);

    expect(h.disks.getAddition(additionId)).toMatchObject({
      status: "refused",
      refusal: { code: "pool-mismatch", message: "The pools on this disk are other, not tank." },
    });
    expect(h.disks.list()).toEqual([]);
    expect(await h.usb.status(device.busId)).toBe("unbound");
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
