import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PoolInUseElsewhere, ZfsOperationFailed } from "../errors.ts";
import { isSupportedZfsVersion, type ZfsPort } from "../ports/zfs.ts";

export interface ZfsHarness {
  readonly port: ZfsPort;
  /**
   * A new pool, exported, with the root dataset, the filesystems `data`, `data/child` and `other`, and the volume
   * `vol`. Names are unique per call.
   */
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

    it("lists filesystems and volumes, and mounts and unmounts one", async () => {
      const pool = await importedPool();
      const mountedState = async () => (await port.listDatasets(pool)).find((dataset) => dataset.name === `${pool}/data`)?.mounted;
      const datasets = await port.listDatasets(pool);
      expect(datasets.map((dataset) => dataset.name).toSorted()).toEqual(
        [pool, `${pool}/data`, `${pool}/data/child`, `${pool}/other`, `${pool}/vol`].toSorted(),
      );
      const filesystems = datasets.filter((dataset) => dataset.type === "filesystem");
      expect(filesystems).toHaveLength(4);
      expect(filesystems.every((dataset) => dataset.mounted && dataset.canMount === "on" && !dataset.encrypted)).toBe(true);
      expect(filesystems.every((dataset) => dataset.mountpoint !== null)).toBe(true);
      expect(datasets.find((dataset) => dataset.name === `${pool}/vol`)).toEqual({
        name: `${pool}/vol`,
        type: "volume",
        mounted: false,
        mountpoint: null,
        canMount: null,
        encrypted: false,
      });

      await port.unmountDataset(`${pool}/data/child`);
      await port.unmountDataset(`${pool}/data`);
      expect(await mountedState()).toBe(false);
      await port.mountDataset(`${pool}/data`);
      expect(await mountedState()).toBe(true);
    });

    it("takes a recursive snapshot of the pool with a label and lists it", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "notlost-manual-20260101T000000Z", { label: "before the move" });
      await port.createSnapshot(pool, "notlost-auto-20260101T010000Z");
      const snapshots = await port.listSnapshots(pool);
      const everyDataset = [pool, `${pool}/data`, `${pool}/data/child`, `${pool}/other`, `${pool}/vol`];
      expect(snapshots.map((snapshot) => snapshot.fullName).toSorted()).toEqual(
        everyDataset
          .flatMap((dataset) => [`${dataset}@notlost-auto-20260101T010000Z`, `${dataset}@notlost-manual-20260101T000000Z`])
          .toSorted(),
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

    it("snapshots a child dataset and the datasets below it only", async () => {
      const pool = await importedPool();
      await port.createSnapshot(`${pool}/data`, "below");
      await port.createSnapshot(`${pool}/vol`, "volume");
      expect((await port.listSnapshots(pool)).map((snapshot) => snapshot.fullName).toSorted()).toEqual(
        [`${pool}/data@below`, `${pool}/data/child@below`, `${pool}/vol@volume`].toSorted(),
      );
    });

    it("refuses a snapshot name that exists", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "same");
      await expect(port.createSnapshot(pool, "same")).rejects.toMatchObject({ reason: "exists" });
      // A child that has it refuses the recursive snapshot of its parent too, and nothing is made.
      await port.createSnapshot(`${pool}/data/child`, "child");
      await expect(port.createSnapshot(`${pool}/data`, "child")).rejects.toMatchObject({ reason: "exists" });
      expect((await port.listSnapshots(pool)).filter((snapshot) => snapshot.name === "child")).toHaveLength(1);
    });

    it("holds and releases one dataset's snapshot, and a held snapshot cannot be destroyed", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "keep");
      await port.hold(`${pool}/data`, "keep");
      const holds = await port.listHolds(`${pool}/data`, "keep");
      expect(holds.map((hold) => ({ snapshot: hold.snapshot, tag: hold.tag }))).toEqual([
        { snapshot: `${pool}/data@keep`, tag: "notlost" },
      ]);
      // Never recursive: the parent and the child of the held dataset keep no hold.
      expect(await port.listHolds(pool, "keep")).toEqual([]);
      expect(await port.listHolds(`${pool}/data/child`, "keep")).toEqual([]);
      const holdCounts = Object.fromEntries((await port.listSnapshots(pool)).map((snapshot) => [snapshot.dataset, snapshot.holdCount]));
      expect(holdCounts).toEqual({ [pool]: 0, [`${pool}/data`]: 1, [`${pool}/data/child`]: 0, [`${pool}/other`]: 0, [`${pool}/vol`]: 0 });
      await expect(port.hold(`${pool}/data`, "keep")).rejects.toMatchObject({ reason: "held" });

      const target = { dataset: `${pool}/data`, name: "keep" };
      const {
        results: [refused],
      } = await port.destroySnapshots([target], { dryRun: false });
      expect(refused).toMatchObject({ dataset: `${pool}/data`, name: "keep", ok: false });
      expect(refused?.message).toBeTruthy();
      // `zfs destroy -n` checks no holds: only the kernel does, at the real destroy.
      const {
        results: [planned],
      } = await port.destroySnapshots([target], { dryRun: true });
      expect(planned).toMatchObject({ ok: true });
      expect(await port.listSnapshots(pool)).toHaveLength(5);

      await expect(port.release(pool, "keep")).rejects.toMatchObject({ reason: "no-such-hold" });
      await port.release(`${pool}/data`, "keep");
      await expect(port.release(`${pool}/data`, "keep")).rejects.toMatchObject({ reason: "no-such-hold" });
      const {
        results: [destroyed],
      } = await port.destroySnapshots([target], { dryRun: false });
      expect(destroyed?.ok).toBe(true);
      expect((await port.listSnapshots(pool)).map((snapshot) => snapshot.dataset)).not.toContain(`${pool}/data`);
    });

    it("destroys one dataset's snapshot and leaves the same name on the others", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "old");
      const { results, totalReclaimBytes } = await port.destroySnapshots([{ dataset: `${pool}/data`, name: "old" }], { dryRun: false });
      expect(results).toEqual([expect.objectContaining({ dataset: `${pool}/data`, name: "old", ok: true })]);
      expect(totalReclaimBytes).toBeNull();
      expect((await port.listSnapshots(pool)).map((snapshot) => snapshot.fullName).toSorted()).toEqual(
        [`${pool}@old`, `${pool}/data/child@old`, `${pool}/other@old`, `${pool}/vol@old`].toSorted(),
      );
    });

    it("lists what a dry run would destroy without destroying it", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "old");
      const {
        results: [plan],
        totalReclaimBytes,
      } = await port.destroySnapshots([{ dataset: pool, name: "old" }], { dryRun: true });
      expect(plan).toMatchObject({ dataset: pool, name: "old", ok: true, message: null });
      // Without `-r`, the target alone.
      expect(plan?.candidates).toEqual([`${pool}@old`]);
      expect(plan?.reclaimBytes).toBeGreaterThanOrEqual(0);
      expect(totalReclaimBytes).toBeGreaterThanOrEqual(0);
      expect(await port.listSnapshots(pool)).toHaveLength(5);
    });

    it("totals a dry run over the targets that passed, leaving a refused one out", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "first");
      await port.createSnapshot(pool, "second");
      const targets = [
        { dataset: pool, name: "first" },
        { dataset: pool, name: "missing" },
        { dataset: `${pool}/data`, name: "first" },
        { dataset: pool, name: "second" },
      ];
      const { results, totalReclaimBytes } = await port.destroySnapshots(targets, { dryRun: true });
      expect(results.map(({ dataset, name: snapshot, ok }) => ({ dataset, name: snapshot, ok }))).toEqual([
        { dataset: pool, name: "first", ok: true },
        { dataset: pool, name: "missing", ok: false },
        { dataset: `${pool}/data`, name: "first", ok: true },
        { dataset: pool, name: "second", ok: true },
      ]);
      // The combined total counts blocks the snapshots share, so it is never below the sum of their own.
      const sum = results.reduce((total, { reclaimBytes }) => total + reclaimBytes, 0);
      expect(totalReclaimBytes).toBeGreaterThanOrEqual(sum);
      expect(await port.listSnapshots(pool)).toHaveLength(10);
    });

    it("has no dry-run total when no target passed", async () => {
      const pool = await importedPool();
      const { results, totalReclaimBytes } = await port.destroySnapshots([{ dataset: pool, name: "missing" }], { dryRun: true });
      expect(results[0]?.ok).toBe(false);
      expect(totalReclaimBytes).toBeNull();
    });

    it("answers each target of a destroy on its own", async () => {
      const pool = await importedPool();
      await port.createSnapshot(pool, "one");
      const targets = [
        { dataset: `${pool}/other`, name: "one" },
        { dataset: `${pool}/other`, name: "missing" },
      ];
      const { results, totalReclaimBytes } = await port.destroySnapshots(targets, { dryRun: false });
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
      const target = { dataset: `${pool}/data`, name: "origin" };
      const {
        results: [refused],
      } = await port.destroySnapshots([target], { dryRun: false });
      expect(refused).toMatchObject({ ok: false, reason: "dependent-clones" });
      expect(refused?.message).toContain(`${pool}/clone`);
      const {
        results: [planned],
      } = await port.destroySnapshots([target], { dryRun: true });
      expect(planned).toMatchObject({ ok: false, reason: "dependent-clones" });
      // The same name on a dataset without a clone goes.
      const {
        results: [other],
      } = await port.destroySnapshots([{ dataset: `${pool}/other`, name: "origin" }], { dryRun: false });
      expect(other?.ok).toBe(true);
    });
  });
}
