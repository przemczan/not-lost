import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PoolInUseElsewhere, ZfsOperationFailed } from "../errors.ts";
import { isSupportedZfsVersion, type ZfsPort } from "../ports/zfs.ts";

export interface ZfsHarness {
  readonly port: ZfsPort;
  /** A new pool, exported, with the root dataset and `data`. Names are unique per call. */
  createExportedPool(): Promise<{ name: string; guid: string }>;
  /** A new exported pool that another system holds. Absent when the host cannot simulate it. */
  createPoolHeldElsewhere?(): Promise<{ name: string; guid: string }>;
  /** Clones `dataset@snapshot` to a new dataset in the same pool. Absent when the host cannot. */
  createClone?(snapshot: string, cloneName: string): Promise<void>;
  cleanup(): Promise<void>;
}

export function describeZfsContract(name: string, makeHarness: () => Promise<ZfsHarness>): void {
  describe(`ZfsPort contract: ${name}`, () => {
    let harness: ZfsHarness;
    let port: ZfsPort;
    beforeEach(async () => {
      harness = await makeHarness();
      port = harness.port;
    });
    afterEach(async () => {
      await harness.cleanup();
    });

    async function importedPool(): Promise<string> {
      const pool = await harness.createExportedPool();
      await port.importPool(pool.guid);
      return pool.name;
    }

    it("reports a supported OpenZFS version", async () => {
      expect(isSupportedZfsVersion(await port.version())).toBe(true);
    });

    it("lists an exported pool as importable, and an imported one as imported", async () => {
      const pool = await harness.createExportedPool();
      expect(await port.listImportablePools()).toContainEqual(
        expect.objectContaining({ name: pool.name, guid: pool.guid, heldElsewhere: false, devices: expect.any(Array) }),
      );
      expect((await port.listImportedPools()).map((imported) => imported.name)).not.toContain(pool.name);

      await port.importPool(pool.guid);
      expect((await port.listImportablePools()).map((importable) => importable.name)).not.toContain(pool.name);
      expect(await port.listImportedPools()).toContainEqual(
        expect.objectContaining({
          name: pool.name,
          guid: pool.guid,
          health: "ONLINE",
          sizeBytes: expect.any(Number),
          devices: expect.any(Array),
        }),
      );

      await port.exportPool(pool.name);
      expect((await port.listImportablePools()).map((importable) => importable.name)).toContain(pool.name);
    });

    it("fails to import a pool that does not exist", async () => {
      await expect(port.importPool("1")).rejects.toBeInstanceOf(ZfsOperationFailed);
    });

    it("refuses a pool held by another system unless forced", async ({ skip }) => {
      const createPoolHeldElsewhere = harness.createPoolHeldElsewhere?.bind(harness);
      skip(createPoolHeldElsewhere === undefined);
      const pool = await createPoolHeldElsewhere!();
      expect(await port.listImportablePools()).toContainEqual(expect.objectContaining({ name: pool.name, heldElsewhere: true }));
      await expect(port.importPool(pool.guid)).rejects.toBeInstanceOf(PoolInUseElsewhere);
      await port.importPool(pool.guid, { force: true });
      expect((await port.listImportedPools()).map((imported) => imported.name)).toContain(pool.name);
    });

    it("lists datasets, and mounts and unmounts one", async () => {
      const pool = await importedPool();
      const mountedState = async () => (await port.listDatasets(pool)).find((dataset) => dataset.name === `${pool}/data`)?.mounted;
      const datasets = await port.listDatasets(pool);
      expect(datasets.map((dataset) => dataset.name)).toEqual([pool, `${pool}/data`]);
      expect(datasets.every((dataset) => dataset.mounted && dataset.canMount === "on" && !dataset.encrypted)).toBe(true);

      await port.unmountDataset(`${pool}/data`);
      expect(await mountedState()).toBe(false);
      await port.mountDataset(`${pool}/data`);
      expect(await mountedState()).toBe(true);
    });

    it("takes a recursive snapshot with a label and lists it", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "notlost-manual-20260101T000000Z", { label: "before the move" });
      await port.createSnapshot(pool, "notlost-auto-20260101T010000Z");
      const snapshots = await port.listSnapshots(pool);
      expect(snapshots.map((snapshot) => snapshot.fullName).toSorted()).toEqual(
        [
          `${pool}@notlost-auto-20260101T010000Z`,
          `${pool}@notlost-manual-20260101T000000Z`,
          `${pool}/data@notlost-auto-20260101T010000Z`,
          `${pool}/data@notlost-manual-20260101T000000Z`,
        ].toSorted(),
      );
      const manual = snapshots.find((snapshot) => snapshot.fullName === `${pool}/data@notlost-manual-20260101T000000Z`);
      expect(manual).toMatchObject({
        dataset: `${pool}/data`,
        name: "notlost-manual-20260101T000000Z",
        label: "before the move",
        holdCount: 0,
      });
      expect(snapshots.find((snapshot) => snapshot.name === "notlost-auto-20260101T010000Z")?.label).toBeNull();
    });

    it("refuses a snapshot name that exists", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "same");
      await expect(port.createSnapshot(pool, "same")).rejects.toMatchObject({ reason: "exists" });
    });

    it("holds and releases a snapshot, and a held snapshot cannot be destroyed", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "keep");
      await port.hold(pool, "keep");
      const holds = await port.listHolds(pool, "keep");
      expect(holds.map((hold) => hold.snapshot).toSorted()).toEqual([`${pool}/data@keep`, `${pool}@keep`].toSorted());
      expect(holds.every((hold) => hold.tag === "notlost")).toBe(true);
      expect((await port.listSnapshots(pool)).every((snapshot) => snapshot.holdCount === 1)).toBe(true);
      await expect(port.hold(pool, "keep")).rejects.toMatchObject({ reason: "held" });

      const {
        results: [refused],
      } = await port.destroySnapshots(pool, ["keep"], { dryRun: false });
      expect(refused?.ok).toBe(false);
      expect(refused?.message).toBeTruthy();
      // `zfs destroy -n` checks no holds: only the kernel does, at the real destroy.
      const {
        results: [planned],
      } = await port.destroySnapshots(pool, ["keep"], { dryRun: true });
      expect(planned).toMatchObject({ ok: true });
      expect(await port.listSnapshots(pool)).toHaveLength(2);

      await port.release(pool, "keep");
      await expect(port.release(pool, "keep")).rejects.toMatchObject({ reason: "no-such-hold" });
      const {
        results: [destroyed],
      } = await port.destroySnapshots(pool, ["keep"], { dryRun: false });
      expect(destroyed?.ok).toBe(true);
      expect(await port.listSnapshots(pool)).toEqual([]);
    });

    it("lists what a dry run would destroy without destroying it", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "old");
      const {
        results: [plan],
        totalReclaimBytes,
      } = await port.destroySnapshots(pool, ["old"], { dryRun: true });
      expect(plan).toMatchObject({ name: "old", ok: true, message: null });
      expect([...(plan?.candidates ?? [])].toSorted()).toEqual([`${pool}/data@old`, `${pool}@old`].toSorted());
      expect(plan?.reclaimBytes).toBeGreaterThanOrEqual(0);
      expect(totalReclaimBytes).toBeGreaterThanOrEqual(0);
      expect(await port.listSnapshots(pool)).toHaveLength(2);
    });

    it("totals a dry run over the names that passed, leaving a refused one out", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "first");
      await port.createSnapshot(pool, "second");
      const { results, totalReclaimBytes } = await port.destroySnapshots(pool, ["first", "missing", "second"], { dryRun: true });
      expect(results.map(({ name: snapshot, ok }) => ({ name: snapshot, ok }))).toEqual([
        { name: "first", ok: true },
        { name: "missing", ok: false },
        { name: "second", ok: true },
      ]);
      // The combined total counts blocks the snapshots share, so it is never below the sum of their own.
      const sum = results.reduce((total, { reclaimBytes }) => total + reclaimBytes, 0);
      expect(totalReclaimBytes).toBeGreaterThanOrEqual(sum);
      expect(await port.listSnapshots(pool)).toHaveLength(4);
    });

    it("has no dry-run total when no name passed", async () => {
      const pool = await importedPool();
      const { results, totalReclaimBytes } = await port.destroySnapshots(pool, ["missing"], { dryRun: true });
      expect(results[0]?.ok).toBe(false);
      expect(totalReclaimBytes).toBeNull();
    });

    it("answers each snapshot of a destroy on its own", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "one");
      const { results, totalReclaimBytes } = await port.destroySnapshots(pool, ["one", "missing"], { dryRun: false });
      expect(totalReclaimBytes).toBeNull();
      expect(results.map(({ name: snapshot, ok }) => ({ name: snapshot, ok }))).toEqual([
        { name: "one", ok: true },
        { name: "missing", ok: false },
      ]);
      expect(results[1]?.message).toBeTruthy();
    });

    it("refuses to destroy a snapshot that has dependent clones", async ({ skip }) => {
      const createClone = harness.createClone?.bind(harness);
      skip(createClone === undefined);
      const pool = await importedPool();
      await port.createSnapshot(pool, "origin");
      await createClone!(`${pool}/data@origin`, `${pool}/clone`);
      const {
        results: [refused],
      } = await port.destroySnapshots(pool, ["origin"], { dryRun: false });
      expect(refused).toMatchObject({ ok: false, reason: "dependent-clones" });
      expect(refused?.message).toContain(`${pool}/clone`);
      const {
        results: [planned],
      } = await port.destroySnapshots(pool, ["origin"], { dryRun: true });
      expect(planned).toMatchObject({ ok: false, reason: "dependent-clones" });
    });
  });
}
