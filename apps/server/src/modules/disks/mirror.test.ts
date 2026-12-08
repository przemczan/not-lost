import { insertPool } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiskHarness, type MirrorPool } from "./test-kit.ts";
import { endedScan, runningScan } from "./testing.ts";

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

const missingSinceOf = (mirror: MirrorPool): (string | null)[] =>
  mirror.sides.map((side) => h.members(mirror.poolId).find((member) => member.vdevGuid === side.member.vdevGuid)?.missingSince ?? null);

const leaseKinds = (poolId: string): string[] => h.disks.getPool(poolId)?.leases.map((lease) => `${lease.kind}:${lease.holderId}`) ?? [];

describe("waking a Mirror Pool", () => {
  it("never wakes a Pool with a side on no added Disk, failing with pool-incomplete", async () => {
    const mirror = h.addMirror({ secondAdded: false });
    await h.disks.ready;

    await expect(h.disks.ensurePoolAwake(mirror.poolId)).rejects.toMatchObject({
      code: "pool-incomplete",
      message: expect.stringContaining(`Pool ${mirror.poolName} is mirrored`),
    });

    expect(h.client.callsTo("usb.bind")).toEqual([]);
    expect(h.client.callsTo("pool.import")).toEqual([]);
    expect(h.poolRow(mirror.poolId)?.problemCode).toBe("pool-incomplete");
  });

  it("imports it whole when both members are listed, binding both Disks", async () => {
    const mirror = h.addMirror();
    await h.disks.ready;

    await h.disks.ensurePoolAwake(mirror.poolId);

    expect(h.client.callsTo("usb.bind")).toHaveLength(2);
    expect(h.disks.getPool(mirror.poolId)).toMatchObject({ state: "imported", problem: null });
    expect(missingSinceOf(mirror)).toEqual([null, null]);
  });

  it("waits up to 90 seconds for both members when both Disks are plugged in", async () => {
    const mirror = h.addMirror({ listed: [true, false] });
    await h.disks.ready;

    const waking = h.disks.ensurePoolAwake(mirror.poolId);
    await tick(60_000);
    expect(h.client.callsTo("pool.import")).toEqual([]);
    h.zfsHost.setPoolMembers(
      mirror.poolName,
      mirror.sides.map((side) => side.member),
    );
    await tick(2000);

    await expect(waking).resolves.toMatchObject({ poolId: mirror.poolId });
    expect(h.disks.getPool(mirror.poolId)).toMatchObject({ state: "imported", problem: null });
  });

  it("imports degraded from the member present after 90 seconds", async () => {
    const mirror = h.addMirror({ listed: [true, false] });
    await h.disks.ready;

    const waking = h.disks.ensurePoolAwake(mirror.poolId);
    await tick(88_000);
    expect(h.client.callsTo("pool.import")).toEqual([]);
    await tick(2000);

    await expect(waking).resolves.toMatchObject({ poolId: mirror.poolId });
    expect(h.poolRow(mirror.poolId)?.problemCode).toBe("pool-degraded");
    expect(missingSinceOf(mirror)).toEqual([null, expect.any(String)]);
  });

  describe("with its other Disk not plugged in", () => {
    it("doesn't wait, and imports degraded with missing_since and pool-degraded shown on the Pool and both Disks", async () => {
      const mirror = h.addMirror({ plugged: [true, false] });
      const [present, missing] = mirror.sides;
      await h.disks.ready;

      await h.disks.ensurePoolAwake(mirror.poolId);

      expect(h.client.callsTo("pool.listImportable")).toHaveLength(1);
      expect(missingSinceOf(mirror)).toEqual([null, expect.any(String)]);
      const problem = {
        code: "pool-degraded",
        message: `Mirrored on ${present.label} and ${missing.label}, but ${missing.label} is missing. Your data has only one copy until it is back.`,
      };
      expect(h.disks.getPool(mirror.poolId)).toMatchObject({
        state: "degraded",
        problem,
        members: expect.arrayContaining([expect.objectContaining({ diskId: missing.id, missingSince: expect.any(String) })]),
      });
      expect(h.disks.state(present.id)).toMatchObject({ power: "awake", problem });
      expect(h.disks.state(missing.id)).toMatchObject({ power: "not-found", problem });
      expect(h.row(missing.id)?.lastWokenAt).toBeNull();
    });

    it("keeps the first time the member was missed over later degraded wakes, and runs on the Pool still succeed", async () => {
      const mirror = h.addMirror({ plugged: [true, false] });
      await h.disks.ready;
      await h.disks.ensurePoolAwake(mirror.poolId);
      const [, since] = missingSinceOf(mirror);
      const imports = h.client.callsTo("pool.import").length;

      await h.disks.ensurePoolAwake(mirror.poolId);
      await h.disks.sleepPool(mirror.poolId);
      await tick(60_000);
      await h.disks.ensurePoolAwake(mirror.poolId);

      expect(h.client.callsTo("pool.import")).toHaveLength(imports + 1);
      expect(missingSinceOf(mirror)).toEqual([null, since]);
    });

    it("refuses with stale-mirror-disk when only the member that missed changes is present, importing nothing", async () => {
      const mirror = h.addMirror({ plugged: [true, false], missingSince: ["2026-11-01T00:00:00.000Z", null] });
      const [stale, current] = mirror.sides;
      await h.disks.ready;

      await expect(h.disks.ensurePoolAwake(mirror.poolId)).rejects.toMatchObject({
        code: "stale-mirror-disk",
        message: `${stale.label} missed the changes made while it was away. Connect ${current.label} to wake this pool.`,
      });

      expect(h.client.callsTo("pool.import")).toEqual([]);
      expect(h.poolRow(mirror.poolId)?.problemCode).toBe("stale-mirror-disk");
    });

    it("fails with not-found when neither Disk is plugged in", async () => {
      const mirror = h.addMirror({ plugged: [false, false] });
      await h.disks.ready;

      await expect(h.disks.ensurePoolAwake(mirror.poolId)).rejects.toMatchObject({ code: "not-found" });
    });
  });

  describe("members it doesn't know", () => {
    it("stops the Pool with unknown-member when a listed vdev GUID isn't a stored member", async () => {
      const mirror = h.addMirror();
      const [first, second] = mirror.sides;
      h.zfsHost.setPoolMembers(mirror.poolName, [first.member, { ...second.member, vdevGuid: "666" }]);
      await h.disks.ready;

      await expect(h.disks.ensurePoolAwake(mirror.poolId)).rejects.toMatchObject({ code: "unknown-member" });

      expect(h.client.callsTo("pool.import")).toEqual([]);
      expect(h.disks.getPool(mirror.poolId)?.problem).toMatchObject({ code: "unknown-member" });
    });

    it("stops the Pool with unknown-member when an absent vdev GUID isn't a stored member", async () => {
      const mirror = h.addMirror({ plugged: [true, false] });
      h.zfsHost.setPoolMembers(mirror.poolName, [mirror.sides[0].member], ["666"]);
      await h.disks.ready;

      await expect(h.disks.ensurePoolAwake(mirror.poolId)).rejects.toMatchObject({ code: "unknown-member" });
      expect(h.client.callsTo("pool.import")).toEqual([]);
    });

    it("stops the Pool with unknown-member when a member's device is on another Disk", async () => {
      const mirror = h.addMirror();
      const [first, second] = mirror.sides;
      h.zfsHost.setPoolMembers(mirror.poolName, [first.member, { ...second.member, disk: first.member.disk }]);
      await h.disks.ready;

      await expect(h.disks.ensurePoolAwake(mirror.poolId)).rejects.toMatchObject({ code: "unknown-member" });
      expect(h.client.callsTo("pool.import")).toEqual([]);
    });
  });

  describe("a migrated Single Pool that is a Mirror", () => {
    const sideA = { vdevGuid: "7001", disk: "sda", partitionUuid: null, partitionNumber: null, wholeDisk: true };
    const sideB = { vdevGuid: "7002", disk: "sdb", partitionUuid: null, partitionNumber: null, wholeDisk: true };

    it("is stored as a Mirror with its other side on no Disk, gets pool-incomplete and isn't imported", async () => {
      const disk = h.add({ hostMembers: [sideA, sideB], hostLayout: "mirror", blockDevices: ["sda"] });
      await h.disks.ready;

      await expect(h.disks.ensurePoolAwake(disk.poolId)).rejects.toMatchObject({ code: "pool-incomplete" });

      expect(h.client.callsTo("pool.import")).toEqual([]);
      expect(h.poolRow(disk.poolId)).toMatchObject({ layout: "mirror", problemCode: "pool-incomplete" });
      expect(h.members(disk.poolId)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ diskId: disk.id, vdevGuid: "7001" }),
          expect.objectContaining({ diskId: null, vdevGuid: "7002", wholeDisk: true }),
        ]),
      );
    });

    it("is stored as a Mirror with its other side linked to the added Disk that holds it, and imported", async () => {
      const disk = h.add({ hostMembers: [sideA, sideB], hostLayout: "mirror", blockDevices: ["sda"] });
      // Listed present, so its Disk is bound and shows its block device.
      const other = h.add({ blockDevices: ["sdb"], poolPresent: false, bound: true });
      await h.disks.ready;

      await h.disks.ensurePoolAwake(disk.poolId);

      expect(h.poolRow(disk.poolId)).toMatchObject({ layout: "mirror", problemCode: null });
      expect(h.members(disk.poolId).map((member) => [member.diskId, member.vdevGuid])).toEqual(
        expect.arrayContaining([
          [disk.id, "7001"],
          [other.id, "7002"],
        ]),
      );
      expect(h.disks.getPool(disk.poolId)?.state).toBe("imported");
    });
  });
});

describe("a Mirror back whole after a degraded spell", () => {
  it("holds the upkeep lease while it resilvers, then clears missing_since and pool-degraded", async () => {
    const mirror = h.addMirror({ missingSince: [null, "2026-11-01T00:00:00.000Z"] });
    h.client.setScan(mirror.poolName, runningScan("resilver"));
    await h.disks.ready;

    await h.disks.ensurePoolAwake(mirror.poolId);
    await tick(0);

    expect(h.poolRow(mirror.poolId)?.problemCode).toBe("pool-degraded");
    expect(leaseKinds(mirror.poolId)).toContain("upkeep:resilver");
    expect(missingSinceOf(mirror)).toEqual([null, "2026-11-01T00:00:00.000Z"]);

    h.client.setScan(mirror.poolName, endedScan(runningScan("resilver")));
    await tick(10_000);

    expect(leaseKinds(mirror.poolId)).not.toContain("upkeep:resilver");
    expect(missingSinceOf(mirror)).toEqual([null, null]);
    expect(h.disks.getPool(mirror.poolId)?.problem).toBeNull();
  });

  it("clears at once when ZFS had nothing to copy", async () => {
    const mirror = h.addMirror({ missingSince: [null, "2026-11-01T00:00:00.000Z"] });
    await h.disks.ready;

    await h.disks.ensurePoolAwake(mirror.poolId);
    await tick(0);

    expect(missingSinceOf(mirror)).toEqual([null, null]);
    expect(h.poolRow(mirror.poolId)?.problemCode).toBeNull();
  });
});

describe("sleeping one Disk of a Mirror", () => {
  it("exports the Pool and lets the other Disk sleep too", async () => {
    const mirror = h.addMirror({ imported: true });
    const [first, second] = mirror.sides;
    await h.disks.ready;

    await h.disks.sleep(first.id);
    await tick(0);

    expect(h.disks.getPool(mirror.poolId)?.state).toBe("not-imported");
    expect(h.disks.state(first.id).power).toBe("asleep");
    expect(h.disks.state(second.id).power).toBe("asleep");
  });

  it("keeps the other Disk awake while another leased Pool holds it", async () => {
    const mirror = h.addMirror({ imported: true });
    const [first, second] = mirror.sides;
    h.zfsHost.addPool({
      name: "other",
      guid: "4040",
      imported: true,
      devices: [second.member.disk],
      members: [{ vdevGuid: "4041", disk: second.member.disk, partitionUuid: null, partitionNumber: 3, wholeDisk: false }],
    });
    insertPool(
      h.database.db,
      { id: "pool-other", name: "other", guid: "4040", layout: "single" },
      [{ diskId: second.id, vdevGuid: null, partitionUuid: null, partitionNumber: null, wholeDisk: null }],
      new Date().toISOString(),
    );
    await h.disks.ready;
    const lease = h.disks.leases.acquireRun("pool-other", { runId: "run-1", keepAwake: true });

    await h.disks.sleep(first.id);
    await tick(0);

    expect(h.disks.getPool(mirror.poolId)?.state).toBe("not-imported");
    expect(h.disks.state(second.id).power).toBe("awake");
    h.disks.leases.release(lease);
  });
});
