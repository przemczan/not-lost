import { setPoolProblem } from "@notlost/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HelperError } from "../../helper/index.ts";
import { DiskHarness, type MirrorPool } from "./test-kit.ts";
import { runningScan } from "./testing.ts";

const SINCE = "2026-11-01T00:00:00.000Z";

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

const leaseKinds = (poolId: string): string[] => h.disks.getPool(poolId)?.leases.map((lease) => lease.kind) ?? [];

/** A Mirror whose first side missed changes and is the only one plugged in, refused once with `stale-mirror-disk`. */
async function staleMirror(): Promise<MirrorPool> {
  const mirror = h.addMirror({ plugged: [true, false], missingSince: [SINCE, null], datasets: [{ name: "docs" }] });
  await h.disks.ready;
  await h.disks.wakePool(mirror.poolId);
  expect(h.poolRow(mirror.poolId)?.problemCode).toBe("stale-mirror-disk");
  return mirror;
}

/** No read-only import was asked for, and no audit entry written. */
function expectNothingDone(): void {
  expect(h.client.callsTo("pool.importReadOnly")).toEqual([]);
  expect(h.audit).toEqual([]);
}

/** The stale Mirror, opened read-only. */
async function openMirror(): Promise<MirrorPool> {
  const mirror = await staleMirror();
  await h.disks.openPoolReadOnly(mirror.poolId, { confirmed: true });
  return mirror;
}

describe("opening a stale mirror disk read-only", () => {
  it("imports its stale side read-only, never forced, mounts its datasets and holds it by hand", async () => {
    const mirror = await staleMirror();
    const [stale, current] = mirror.sides;

    await h.disks.openPoolReadOnly(mirror.poolId, { confirmed: true });

    expect(h.client.callsTo("pool.importReadOnly")).toEqual([`pool.importReadOnly {"guid":"${mirror.guid}"}`]);
    expect(h.client.callsTo("pool.import")).toEqual([]);
    expect(h.client.callsTo("pool.importForce")).toEqual([]);
    expect(h.client.callsTo("usb.bind")).toEqual([`usb.bind {"busId":"${stale.busId}"}`]);
    const datasets = await h.zfsHost.fileSystem.listDatasets(mirror.poolName);
    expect(datasets.find((dataset) => dataset.name === `${mirror.poolName}/docs`)?.mounted).toBe(true);
    expect(h.disks.getPool(mirror.poolId)).toMatchObject({
      readOnly: { otherDiskFound: false },
      problem: { code: "stale-mirror-disk" },
    });
    expect(leaseKinds(mirror.poolId)).toEqual(["hand"]);
    expect(missingSinceOf(mirror)).toEqual([SINCE, null]);
    expect(h.audit).toEqual([
      expect.objectContaining({
        action: "pool-open-read-only",
        result: "succeeded",
        detail:
          `Opened pool ${mirror.poolName} (GUID ${mirror.guid}) read-only from ${stale.label}, which missed the changes made ` +
          `since ${SINCE} while ${current.label} was not found.`,
      }),
    ]);
  });

  it("writes a failed audit entry with the host's message when the import fails, and keeps stale-mirror-disk", async () => {
    const mirror = await staleMirror();
    h.client.failNext("pool.importReadOnly", new HelperError("CommandFailed", "cannot import: I/O error"));

    await h.disks.openPoolReadOnly(mirror.poolId, { confirmed: true });

    expect(h.disks.getPool(mirror.poolId)).toMatchObject({ state: "not-imported", readOnly: null, problem: { code: "stale-mirror-disk" } });
    expect(h.audit).toEqual([
      expect.objectContaining({
        action: "pool-open-read-only",
        result: "failed",
        detail: expect.stringMatching(/^Opening pool .* failed: cannot import: I\/O error$/),
      }),
    ]);
    expect(missingSinceOf(mirror)).toEqual([SINCE, null]);
  });

  it("fails with pool-in-use-elsewhere when another system holds the pool, and never forces", async () => {
    const mirror = await staleMirror();
    h.client.failNext("pool.importReadOnly", new HelperError("PoolInUseElsewhere", "pool was previously in use from another system."));

    await h.disks.openPoolReadOnly(mirror.poolId, { confirmed: true });

    expect(h.poolRow(mirror.poolId)?.problemCode).toBe("pool-in-use-elsewhere");
    expect(h.client.callsTo("pool.importForce")).toEqual([]);
    expect(h.audit).toEqual([expect.objectContaining({ action: "pool-open-read-only", result: "failed" })]);
  });

  describe("is refused before any host command, writing no audit entry", () => {
    it("without stale-mirror-disk", async () => {
      const mirror = h.addMirror({ plugged: [true, false], missingSince: [SINCE, null] });
      await h.disks.ready;

      await expect(h.disks.openPoolReadOnly(mirror.poolId, { confirmed: true })).rejects.toMatchObject({ code: "not-applicable" });
      expectNothingDone();
    });

    it("while the other side's Disk is found", async () => {
      const mirror = h.addMirror({ plugged: [true, true], missingSince: [SINCE, null] });
      setPoolProblem(h.database.db, mirror.poolId, { code: "stale-mirror-disk", message: "Stale.", at: SINCE });
      await h.disks.ready;

      await expect(h.disks.openPoolReadOnly(mirror.poolId, { confirmed: true })).rejects.toMatchObject({ code: "not-applicable" });
      expectNothingDone();
    });

    it("when the side here isn't the one that missed changes", async () => {
      const mirror = h.addMirror({ plugged: [true, false], missingSince: [null, SINCE] });
      setPoolProblem(h.database.db, mirror.poolId, { code: "stale-mirror-disk", message: "Stale.", at: SINCE });
      await h.disks.ready;

      await expect(h.disks.openPoolReadOnly(mirror.poolId, { confirmed: true })).rejects.toMatchObject({ code: "not-applicable" });
      expectNothingDone();
    });

    it("while it is open already", async () => {
      const mirror = await openMirror();
      h.audit.length = 0;

      await expect(h.disks.openPoolReadOnly(mirror.poolId, { confirmed: true })).rejects.toMatchObject({ code: "not-applicable" });
      expect(h.client.callsTo("pool.importReadOnly")).toHaveLength(1);
      expect(h.audit).toEqual([]);
    });

    it("while a run holds the Pool", async () => {
      const mirror = await staleMirror();
      h.disks.leases.acquireRun(mirror.poolId, { runId: "run-1", keepAwake: false });

      await expect(h.disks.openPoolReadOnly(mirror.poolId, { confirmed: true })).rejects.toMatchObject({ code: "run-active" });
      expectNothingDone();
    });
  });
});

describe("a Pool open read-only", () => {
  it("refuses a wake, Import anyway and a scrub with read-only, and a run's wake with the Pool's message", async () => {
    const mirror = await openMirror();

    await expect(h.disks.wakePool(mirror.poolId)).rejects.toMatchObject({ code: "read-only" });
    await expect(h.disks.importAnyway(mirror.poolId, { confirmed: true })).rejects.toMatchObject({ code: "read-only" });
    await expect(h.disks.scrubPool(mirror.poolId, "start")).rejects.toMatchObject({ code: "read-only" });
    await expect(h.disks.ensurePoolAwake(mirror.poolId)).rejects.toMatchObject({
      code: "read-only",
      message: `Pool ${mirror.poolName} is open read-only.`,
    });
    expect(() => {
      h.disks.requirePoolWritable(mirror.poolId);
    }).toThrow(expect.objectContaining({ code: "read-only" }));
    expect(h.client.callsTo("pool.scrub")).toEqual([]);
  });

  it("refuses dataset changes, but not reads", async () => {
    const mirror = await openMirror();
    const work = vi.fn<() => Promise<string>>(() => Promise.resolve("done"));

    await expect(h.disks.changePoolDatasets(mirror.poolId, { refusedBy: "nothing" }, work)).rejects.toMatchObject({ code: "read-only" });
    expect(work).not.toHaveBeenCalled();
    await expect(h.disks.changePoolDatasets(mirror.poolId, { refusedBy: "nothing", readsOnly: true }, work)).resolves.toBe("done");
  });

  it("can be browsed", async () => {
    const mirror = await openMirror();

    expect(h.disks.requirePoolAwake(mirror.poolId)).toMatchObject({ poolName: mirror.poolName, locked: false });
  });

  it("blocks Destroy pool and the mirror disk flows with read-only", async () => {
    const mirror = await openMirror();

    expect(h.disks.getPool(mirror.poolId)?.destroy.blocked).toBe("read-only");
    await expect(h.disks.destroyPool(mirror.poolId, { id: "c", typed: mirror.poolName })).rejects.toMatchObject({ code: "read-only" });
    await expect(
      h.disks.mirrorDisks.start(mirror.poolId, { mode: "replace", member: mirror.sides[1].member.vdevGuid }),
    ).rejects.toMatchObject({ code: "read-only" });
    expect(h.client.callsTo("pool.destroy")).toEqual([]);
  });

  it("is skipped by a Disk's wake", async () => {
    const mirror = await openMirror();

    await h.disks.wake(mirror.sides[0].id);

    expect(h.client.callsTo("pool.import")).toEqual([]);
    expect(h.client.callsTo("pool.importReadOnly")).toHaveLength(1);
  });

  it("closes on Export, keeping stale-mirror-disk, and the next wake is still refused", async () => {
    const mirror = await openMirror();

    await h.disks.exportPool(mirror.poolId);

    expect(h.disks.getPool(mirror.poolId)).toMatchObject({ state: "not-imported", readOnly: null, problem: { code: "stale-mirror-disk" } });
    await expect(h.disks.ensurePoolAwake(mirror.poolId)).rejects.toMatchObject({ code: "stale-mirror-disk" });
    expect(h.client.callsTo("pool.import")).toEqual([]);
    expect(missingSinceOf(mirror)).toEqual([SINCE, null]);
  });

  it("sleeps by itself once its hand lease ends, keeping stale-mirror-disk", async () => {
    const mirror = await openMirror();

    await tick(10 * 60_000);

    expect(h.disks.getPool(mirror.poolId)).toMatchObject({ state: "not-imported", readOnly: null, problem: { code: "stale-mirror-disk" } });
    expect(h.disks.state(mirror.sides[0].id).power).toBe("asleep");
    expect(missingSinceOf(mirror)).toEqual([SINCE, null]);
  });

  it("stays open when the other Disk appears, and Close and wake then imports it whole", async () => {
    const mirror = await openMirror();
    const [stale, current] = mirror.sides;
    h.usb.addDevice({
      busId: current.busId,
      vendor: "0781",
      product: "5583",
      serial: "M1-1",
      bound: false,
      blockDevices: [current.member.disk],
    });
    await tick(5000);

    expect(h.disks.getPool(mirror.poolId)).toMatchObject({ readOnly: { otherDiskFound: true } });
    expect(h.client.callsTo("pool.export")).toEqual([]);

    await h.disks.exportPool(mirror.poolId);
    h.zfsHost.setPoolMembers(mirror.poolName, [stale.member, current.member], []);
    h.client.setScan(mirror.poolName, runningScan("resilver"));
    await h.disks.wakePool(mirror.poolId);
    await tick(0);

    expect(h.client.callsTo("pool.import")).toEqual([`pool.import {"guid":"${mirror.guid}"}`]);
    expect(h.disks.getPool(mirror.poolId)).toMatchObject({ state: "imported", readOnly: null, problem: { code: "pool-degraded" } });
    expect(leaseKinds(mirror.poolId)).toContain("upkeep");
    // Until the resilver has copied the changes onto the stale side.
    expect(missingSinceOf(mirror)).toEqual([SINCE, null]);
  });

  it("is found read-only after a restart, held by a restart lease", async () => {
    const mirror = h.addMirror({ plugged: [true, false], missingSince: [SINCE, null] });
    await h.zfsHost.fileSystem.importPool(mirror.guid, { readOnly: true });

    await h.disks.ready;

    expect(h.disks.getPool(mirror.poolId)).toMatchObject({ readOnly: { otherDiskFound: false } });
    expect(leaseKinds(mirror.poolId)).toEqual(["restart"]);
    await expect(h.disks.wakePool(mirror.poolId)).rejects.toMatchObject({ code: "read-only" });
    expect(h.client.callsTo("pool.export")).toEqual([]);
    expect(missingSinceOf(mirror)).toEqual([SINCE, null]);
  });
});
