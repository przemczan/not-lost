import type { PoolScan } from "@notlost/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import { DiskHarness } from "./test-kit.ts";
import { endedScan, runningScan } from "./testing.ts";

let h: DiskHarness;

const tick = async (milliseconds: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(milliseconds);
};
const TEN_MINUTES = 10 * 60_000;

beforeEach(() => {
  vi.useFakeTimers();
  h = new DiskHarness();
});

afterEach(() => {
  h.disks.close();
  vi.useRealTimers();
});

const leaseKinds = (poolId: string): string[] => h.disks.getPool(poolId)?.leases.map((lease) => `${lease.kind}:${lease.holderId}`) ?? [];

describe("an imported Pool's status", () => {
  it("is read after the first pass and shows each member's Disk by its vdev GUID", async () => {
    const disk = h.add({
      imported: true,
      label: "Photos",
      storedVdevGuid: "7001",
      hostMembers: [
        { vdevGuid: "7001", disk: "sda", partitionUuid: null, partitionNumber: null, wholeDisk: true },
        { vdevGuid: "7002", disk: "sdz", partitionUuid: null, partitionNumber: null, wholeDisk: true },
      ],
      hostLayout: "single",
    });
    await h.disks.ready;
    await tick(0);

    expect(h.client.callsTo("pool.status")).toEqual([`pool.status ${JSON.stringify({ pool: disk.poolName })}`]);
    const status = await h.disks.poolStatus(disk.poolId);
    expect(status).toMatchObject({
      state: "online",
      members: [
        { vdevGuid: "7001", diskId: disk.id, diskLabel: "Photos", device: "sda", state: "online" },
        { vdevGuid: "7002", diskId: null, diskLabel: null, device: "sdz" },
      ],
      scan: null,
      dataErrors: 0,
      message: null,
      readAt: expect.any(String),
    });
    // Read less than 5 s ago: a request doesn't read again.
    expect(h.client.callsTo("pool.status")).toHaveLength(1);
    await expect(h.disks.poolStatus("nope")).rejects.toMatchObject({ code: "unknown-pool" });
  });

  it("is read again by a request once the last read is 5 s old, and every 60 s while no scan runs", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    await tick(0);

    await tick(5000);
    await h.disks.poolStatus(disk.poolId);
    expect(h.client.callsTo("pool.status")).toHaveLength(2);

    await tick(50_000);
    expect(h.client.callsTo("pool.status")).toHaveLength(2);
    await tick(15_000);
    expect(h.client.callsTo("pool.status")).toHaveLength(3);
  });

  it("is never read while the Pool isn't imported", async () => {
    const asleep = h.add();
    const awake = h.add({ imported: true });
    await h.disks.ready;
    await tick(0);

    await h.disks.sleep(awake.id);
    const before = h.client.callsTo("pool.status").length;
    await tick(5 * 60_000);

    expect(await h.disks.poolStatus(asleep.poolId)).toBeNull();
    expect(await h.disks.poolStatus(awake.poolId)).toBeNull();
    expect(h.client.callsTo("pool.status")).toHaveLength(before);
    expect(h.client.callsTo("pool.status").every((call) => !call.includes(asleep.poolName))).toBe(true);
  });

  it("keeps the last status and the lease when a read fails", async () => {
    const disk = h.add({ imported: true });
    h.client.setScan(disk.poolName, runningScan("scrub"));
    await h.disks.ready;
    await tick(0);
    const first = await h.disks.poolStatus(disk.poolId);

    h.client.failNext("pool.status", new HelperError("CommandFailed", "zpool failed"));
    await tick(10_000);
    expect(h.client.callsTo("pool.status")).toHaveLength(2);
    // The request's own read fails too.
    h.client.failNext("pool.status", new HelperError("CommandFailed", "zpool failed"));

    expect(await h.disks.poolStatus(disk.poolId)).toMatchObject({ readAt: first?.readAt, scan: { kind: "scrub" } });
    expect(leaseKinds(disk.poolId)).toContain("upkeep:scrub");
  });
});

describe("the upkeep lease", () => {
  it("is held during a scrub, keeps the idle Disk awake, and ends when the scrub does", async () => {
    const disk = h.add({ imported: true });
    const ended: [string, PoolScan][] = [];
    h.disks.onScanEnded((poolId, scan) => ended.push([poolId, scan]));
    await h.disks.ready;
    await tick(0);

    await h.disks.scrubPool(disk.poolId, "start");
    expect(h.client.callsTo("pool.scrub")).toEqual([`pool.scrub ${JSON.stringify({ pool: disk.poolName, action: "start" })}`]);
    expect(leaseKinds(disk.poolId)).toEqual(["restart:restart", "upkeep:scrub"]);
    expect(h.disks.getPool(disk.poolId)?.scan).toMatchObject({ kind: "scrub", progress: 0 });
    expect(h.disks.getPool(disk.poolId)?.leases.find((lease) => lease.kind === "upkeep")?.expiresAt).toBeNull();

    // The restart lease ends; the scrub keeps the Disk awake.
    await tick(TEN_MINUTES);
    expect(h.disks.state(disk.id).power).toBe("awake");
    expect(h.client.callsTo("usb.unbind")).toEqual([]);

    const reads = h.client.callsTo("pool.status").length;
    h.client.setScan(disk.poolName, endedScan(runningScan("scrub")));
    await tick(10_000);
    expect(h.client.callsTo("pool.status").length).toBe(reads + 1);
    expect(ended).toEqual([[disk.poolId, expect.objectContaining({ kind: "scrub", state: "finished" })]]);
    expect(h.disks.getPool(disk.poolId)?.scan).toBeNull();
    await tick(0);
    expect(h.disks.state(disk.id).power).toBe("asleep");
  });

  it("tells the Disk's listeners when the scan changes", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    await tick(0);
    const scans: unknown[] = [];
    h.disks.onStateChange((state) => {
      if (state.diskId === disk.id) scans.push(h.disks.get(disk.id)?.pools[0]?.scan ?? null);
    });

    h.client.setScan(disk.poolName, runningScan("resilver", 0.5));
    await tick(60_000);

    expect(scans).toContainEqual(expect.objectContaining({ kind: "resilver", progress: 0.5 }));
  });

  it("ends when the Pool is exported", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    await h.disks.scrubPool(disk.poolId, "start");

    await h.disks.exportPool(disk.poolId, { stopScrub: true });

    expect(h.disks.getPool(disk.poolId)).toMatchObject({ state: "not-imported", leases: [], scan: null });
  });

  it("ends when the Disk is unplugged", async () => {
    const disk = h.add({ imported: true });
    h.client.setScan(disk.poolName, runningScan("scrub"));
    await h.disks.ready;
    await tick(0);
    expect(leaseKinds(disk.poolId)).toContain("upkeep:scrub");

    h.usb.removeDevice(disk.busId);
    await h.zfsHost.fileSystem.exportPool(disk.poolName);
    await tick(5000);

    expect(leaseKinds(disk.poolId)).not.toContain("upkeep:scrub");
    expect(h.disks.state(disk.id).power).toBe("not-found");
  });

  it("is taken for a scan found running after a restart", async () => {
    const disk = h.add({ imported: true });
    h.client.setScan(disk.poolName, runningScan("resilver"));
    await h.disks.ready;
    await tick(0);

    expect(leaseKinds(disk.poolId)).toEqual(["restart:restart", "upkeep:resilver"]);
    await tick(TEN_MINUTES);
    expect(leaseKinds(disk.poolId)).toEqual(["upkeep:resilver"]);
    expect(h.disks.state(disk.id).power).toBe("awake");
  });

  it("is read every 10 s while a scan runs", async () => {
    const disk = h.add({ imported: true });
    h.client.setScan(disk.poolName, runningScan("scrub"));
    await h.disks.ready;
    await tick(0);
    const reads = h.client.callsTo("pool.status").length;

    await tick(30_000);

    expect(h.client.callsTo("pool.status").length).toBe(reads + 3);
  });
});

describe("a scrub by hand", () => {
  it("needs the Pool imported, and is refused during a resilver", async () => {
    const asleep = h.add();
    const resilvering = h.add({ imported: true });
    h.client.setScan(resilvering.poolName, runningScan("resilver"));
    await h.disks.ready;
    await tick(0);

    await expect(h.disks.scrubPool(asleep.poolId, "start")).rejects.toMatchObject({ code: "asleep" });
    await expect(h.disks.scrubPool(resilvering.poolId, "start")).rejects.toMatchObject({ code: "resilvering" });
    await expect(h.disks.scrubPool(resilvering.poolId, "stop")).rejects.toMatchObject({ code: "resilvering" });
    await expect(h.disks.scrubPool("nope", "start")).rejects.toMatchObject({ code: "unknown-pool" });
    expect(h.client.callsTo("pool.scrub")).toEqual([]);
  });

  it("stops, and the read after it ends the lease", async () => {
    const disk = h.add({ imported: true });
    await h.disks.ready;
    await h.disks.scrubPool(disk.poolId, "start");

    await h.disks.scrubPool(disk.poolId, "stop");

    expect(leaseKinds(disk.poolId)).not.toContain("upkeep:scrub");
    expect(await h.disks.poolStatus(disk.poolId)).toMatchObject({ scan: { kind: "scrub", state: "canceled" } });
  });
});
