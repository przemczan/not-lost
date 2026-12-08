import type { ZfsFailureReason } from "../errors.ts";
import {
  HOLD_TAG,
  type DatasetSnapshot,
  type DestroySnapshotResult,
  type DestroySnapshotsOutcome,
  type Snapshot,
  type SnapshotHold,
  type ZfsPort,
  type ZfsVersion,
} from "../ports/zfs.ts";
import { FailureInjector } from "./failure.ts";
import { failure, fullName, poolOf, type FakeZfsState } from "./zfsState.ts";

/** The `ZfsPort` view of a `FakeZfsHost`: `zfs version`, snapshots and holds. */
export class FakeZfsPort implements ZfsPort {
  readonly failures = new FailureInjector();
  private readonly state: FakeZfsState;

  constructor(state: FakeZfsState) {
    this.state = state;
  }

  async version(): Promise<ZfsVersion> {
    this.failures.check("version");
    return this.state.zfsVersion;
  }
  async listSnapshots(pool: string): Promise<Snapshot[]> {
    this.failures.check("listSnapshots");
    this.state.requireImportedPool(pool);
    return this.state
      .snapshotsOf(pool)
      .toSorted((a, b) => a.createdAtEpochSeconds - b.createdAtEpochSeconds)
      .map((snapshot) => ({
        fullName: fullName(snapshot),
        dataset: snapshot.dataset,
        name: snapshot.name,
        createdAtEpochSeconds: snapshot.createdAtEpochSeconds,
        usedBytes: snapshot.usedBytes,
        referencedBytes: snapshot.usedBytes,
        holdCount: snapshot.holds.size,
        label: snapshot.label,
      }));
  }
  /** Recursive below `dataset`, all or nothing, as `zfs snapshot -r` is. */
  async createSnapshot(dataset: string, name: string, { label }: { readonly label?: string } = {}): Promise<void> {
    this.failures.check("createSnapshot");
    this.state.refuseIfReadOnly(poolOf(dataset), `cannot create snapshot '${dataset}@${name}'`);
    if (this.state.findDataset(dataset) === undefined) throw failure("not-found", `cannot open '${dataset}': dataset does not exist`);
    const datasets = [...(this.state.pools.get(poolOf(dataset))?.datasets.keys() ?? [])].filter(
      (candidate) => candidate === dataset || candidate.startsWith(`${dataset}/`),
    );
    const existing = datasets.find((candidate) => this.state.findSnapshot(candidate, name) !== undefined);
    if (existing !== undefined) throw failure("exists", `cannot create snapshot '${existing}@${name}': dataset already exists`);
    for (const target of datasets) this.state.addSnapshot({ dataset: target, name, label: label || null });
  }
  /**
   * One `dataset@name` per target, never recursive. A dry run refuses a missing snapshot and a dependent clone, as
   * `zfs destroy -n` does; it passes a held one, since only the kernel checks holds, at the real destroy. Its total
   * is the `usedBytes` of the targets that passed, as their own results count them: the fake has no blocks shared
   * between snapshots.
   */
  async destroySnapshots(targets: readonly DatasetSnapshot[], { dryRun }: { readonly dryRun: boolean }): Promise<DestroySnapshotsOutcome> {
    this.failures.check("destroySnapshots");
    const results = targets.map((target) => this.destroyOne(target, dryRun));
    const passed = results.filter((result) => result.ok);
    const totalReclaimBytes = dryRun && passed.length > 0 ? passed.reduce((sum, { reclaimBytes }) => sum + reclaimBytes, 0) : null;
    return { results, totalReclaimBytes };
  }
  async hold(dataset: string, name: string): Promise<void> {
    this.failures.check("hold");
    this.state.refuseIfReadOnly(poolOf(dataset), `cannot hold snapshot '${dataset}@${name}'`);
    const snapshot = this.state.findSnapshot(dataset, name);
    if (snapshot === undefined) throw failure("not-found", `cannot hold snapshot '${dataset}@${name}': dataset does not exist`);
    if (snapshot.holds.has(HOLD_TAG))
      throw failure("held", `cannot hold snapshot '${dataset}@${name}': tag already exists on this dataset`);
    snapshot.holds.set(HOLD_TAG, new Date(this.state.clock() * 1000).toUTCString());
  }
  async release(dataset: string, name: string): Promise<void> {
    this.failures.check("release");
    this.state.refuseIfReadOnly(poolOf(dataset), `cannot release hold from snapshot '${dataset}@${name}'`);
    const snapshot = this.state.findSnapshot(dataset, name);
    if (snapshot === undefined) {
      throw failure("not-found", `cannot release hold from snapshot '${dataset}@${name}': dataset does not exist`);
    }
    if (!snapshot.holds.has(HOLD_TAG)) {
      throw failure("no-such-hold", `cannot release hold from snapshot '${dataset}@${name}': no such tag on this dataset`);
    }
    snapshot.holds.delete(HOLD_TAG);
  }
  async listHolds(dataset: string, name: string): Promise<SnapshotHold[]> {
    this.failures.check("listHolds");
    const snapshot = this.state.findSnapshot(dataset, name);
    if (snapshot === undefined) throw failure("not-found", `cannot open '${dataset}@${name}': dataset does not exist`);
    return [...snapshot.holds].map(([tag, createdAt]) => ({ snapshot: fullName(snapshot), tag, createdAt }));
  }

  private destroyOne({ dataset, name }: DatasetSnapshot, dryRun: boolean): DestroySnapshotResult {
    const target = this.state.findSnapshot(dataset, name);
    const fail = (reason: ZfsFailureReason, message: string): DestroySnapshotResult => ({
      dataset,
      name,
      ok: false,
      message,
      reason,
      candidates: [],
      reclaimBytes: 0,
    });
    if (target === undefined) return fail("not-found", "could not find any snapshots to destroy; check snapshot names.");
    const origin = fullName(target);
    const dependents = [...this.state.clones].filter(([, cloneOrigin]) => cloneOrigin === origin).map(([clone]) => clone);
    if (dependents.length > 0) {
      return fail(
        "dependent-clones",
        `cannot destroy '${origin}': snapshot has dependent clones\nuse '-R' to destroy the following datasets:\n${dependents.join("\n")}`,
      );
    }
    if (dryRun) return { dataset, name, ok: true, message: null, reason: null, candidates: [origin], reclaimBytes: target.usedBytes };
    if (this.state.pools.get(poolOf(dataset))?.readOnly === true)
      return fail("read-only", `cannot destroy snapshot ${origin}: pool is read-only`);
    if (target.holds.size > 0) return fail("busy", `cannot destroy snapshot ${origin}: dataset is busy`);
    this.state.snapshots.splice(this.state.snapshots.indexOf(target), 1);
    return { dataset, name, ok: true, message: null, reason: null, candidates: [], reclaimBytes: 0 };
  }
}
