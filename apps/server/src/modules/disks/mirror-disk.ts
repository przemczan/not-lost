import type {
  ConfirmationArgument,
  DiskPreparation,
  MirrorDiskBlock,
  MirrorDiskCandidate,
  MirrorDiskChange,
  MirrorDiskMode,
  MirrorDiskQuery,
  MirrorDiskSide,
  MirrorDiskStep,
  PoolStatusView,
} from "@notlost/contracts";
import {
  addPoolMember,
  getDisk,
  getPool,
  listPoolMembers,
  markMemberLost,
  setPoolLayout,
  setPoolProblem,
  type PoolMemberRow,
  type PoolRow,
} from "@notlost/core";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import { poolAuditSubject } from "../audit/pool-subject.ts";
import { formatBytes } from "../datasets/bytes.ts";
import type { DevicesCore } from "./devices-core.ts";
import { isPoolImported, isPoolReadOnly } from "./disk-state.ts";
import { commandRan } from "./errors.ts";
import { poolsOfDisk } from "./links.ts";
import { degradedMessageOf, memberLabel } from "./mirror-problems.ts";
import { poolKey } from "./operation-queue.ts";
import type { PoolStatusReads } from "./pool-status.ts";
import type { Preparations } from "./preparation.ts";
import { importedPool } from "./presence.ts";
import { findDisk, type UsbDevice } from "./recognition.ts";
import { MirrorDiskError, MirrorDiskLostError, PreparationError, type MirrorDiskFlows } from "./types.ts";

export interface MirrorDiskDeps {
  readonly core: DevicesCore;
  readonly status: PoolStatusReads;
  readonly preparations: Pick<Preparations, "candidates" | "get" | "noteAttached" | "onChange">;
}

/** A Pool's flow as this server saw it; lost on a restart, when it is read back from the host and the stored members. */
interface Flow {
  readonly mode: MirrorDiskMode;
  /** Replace only: the side that leaves, by vdev GUID. */
  readonly member: string | null;
  /** The new disk, once Attach or Replace ran on it. */
  busId: string | null;
  /** The new side, once attached or replaced. */
  newVdevGuid: string | null;
  activity: MirrorDiskChange["activity"];
  /** The `hand` lease held from Start until Add disk is done or the flow is left. */
  leaseId: string | null;
  /** Replace only: the side that leaves as the last view showed it, kept for the done alert once ZFS detached it. */
  leaving: MirrorDiskChange["leaving"];
}

/** The lease holder of a mirror disk flow's `hand` lease. */
const HOLDER = "mirror-disk";

/** Why a flow is blocked, in the words the error carries (devices spec). */
const blockMessages: { readonly [Block in MirrorDiskBlock]: (mode: MirrorDiskMode) => string } = {
  asleep: () => "Wake the pool first.",
  "read-only": () => "The pool is open read-only. Close it first.",
  "run-active": () => "A sync run is queued or running on this pool.",
  resilvering: () => "This pool is copying data onto a disk. Wait until it is done.",
  "wrong-layout": (mode) =>
    mode === "add" ? "This pool is mirrored already: replace one of its disks instead." : "Only a mirrored pool has a disk to replace.",
};

const confirmationReasons = ["confirmation-required", "confirmation-mismatch", "confirmation-expired", "confirmation-stale"] as const;

/**
 * Add a mirror disk and Replace a mirror disk (devices spec). Pick and Wipe are Prepare a disk's, on the new disk's
 * preparation; Attach (`pool.attachMirrorDisk`) or Replace (`pool.replaceMirrorDisk`) stores the new side as a member
 * on no Disk; Add disk is Prepare's again, and links it. The flows live in memory by Pool, but each view is read from
 * the host and the stored members, so a reload or a restart goes on where it was.
 */
export class MirrorDiskChanges implements MirrorDiskFlows {
  readonly #deps: MirrorDiskDeps;
  readonly #flows = new Map<string, Flow>();

  constructor(deps: MirrorDiskDeps) {
    this.#deps = deps;
    // Add disk is done: the Pool is given back.
    deps.preparations.onChange((preparation) => {
      if (preparation.addition?.status !== "added") return;
      for (const [poolId, flow] of this.#flows) {
        if (flow.busId === preparation.busId && flow.newVdevGuid !== null) this.#release(poolId, flow);
      }
    });
  }

  async get(poolId: string, query: MirrorDiskQuery): Promise<MirrorDiskChange> {
    const pool = this.#pool(poolId);
    return this.#compose(pool, query.mode, query.member ?? null, query.busId ?? null);
  }

  async start(poolId: string, query: Pick<MirrorDiskQuery, "mode" | "member">): Promise<MirrorDiskChange> {
    const pool = this.#pool(poolId);
    const { mode } = query;
    const member = mode === "replace" ? (query.member ?? null) : null;
    const change = await this.#compose(pool, mode, member, null);
    if (change.blocked !== null) throw new MirrorDiskError(change.blocked, blockMessages[change.blocked](mode));
    const known = this.#flows.get(poolId);
    let flow = this.#flowFor(poolId, mode, member);
    if (flow === undefined) {
      flow = { mode, member, busId: null, newVdevGuid: null, activity: null, leaseId: known?.leaseId ?? null, leaving: null };
      this.#flows.set(poolId, flow);
    }
    flow.leaseId ??= this.#deps.core.leases.acquire(poolId, { kind: "hand", holderId: HOLDER });
    return change;
  }

  leave(poolId: string): void {
    const flow = this.#flows.get(poolId);
    if (flow === undefined) return;
    this.#flows.delete(poolId);
    this.#release(poolId, flow);
  }

  async attach(poolId: string, busId: string): Promise<MirrorDiskChange> {
    const { core } = this.#deps;
    const pool = this.#pool(poolId);
    await this.#deps.status.fresh(poolId);
    this.#requireUnblocked(pool, "add");
    const staying = listPoolMembers(core.db, poolId).find((member) => member.vdevGuid !== null);
    if (staying?.vdevGuid === undefined || staying.vdevGuid === null) {
      throw new MirrorDiskError("not-found", "NotLost doesn't know the pool's disk yet. Wake the pool once first.");
    }
    const member = staying.vdevGuid;
    await this.#checkNewDisk(busId, staying);
    const flow = this.#flow(poolId, "add", null);
    await core.queue.run(poolKey(poolId), async () => {
      // A sleep or a run may have come first.
      const current = this.#pool(poolId);
      this.#requireUnblocked(current, "add");
      flow.busId = busId;
      flow.activity = { status: "running", message: null };
      let answer;
      try {
        answer = await core.env.mutate(() =>
          core.env.helper.call("pool.attachMirrorDisk", {
            pool: this.#hostName(current),
            member,
            device: { busId, partition: "whole" },
          }),
        );
      } catch (error) {
        throw this.#failed(flow, error, "attach-failed");
      }
      this.#stored(current, answer.vdevGuid, flow, busId, { layout: "mirror" });
    });
    return this.#afterChange(poolId, "add", null);
  }

  async replace(
    poolId: string,
    body: { readonly busId: string; readonly member: string; readonly confirmation: ConfirmationArgument },
  ): Promise<MirrorDiskChange> {
    const { core } = this.#deps;
    const { busId, member, confirmation } = body;
    const pool = this.#pool(poolId);
    await this.#deps.status.fresh(poolId);
    this.#requireUnblocked(pool, "replace");
    const stored = listPoolMembers(core.db, poolId);
    const leaving = stored.find((candidate) => candidate.vdevGuid === member);
    if (leaving === undefined) throw new MirrorDiskError("not-found", "The pool has no such disk.");
    const staying = stayingOf(stored, leaving, null);
    const device = await this.#checkNewDisk(busId, staying);
    const flow = this.#flow(poolId, "replace", member);
    await core.queue.run(poolKey(poolId), async () => {
      const current = this.#pool(poolId);
      this.#requireUnblocked(current, "replace");
      const audit = this.#replaceAudit(current, leaving, device, confirmation);
      flow.busId = busId;
      flow.activity = { status: "running", message: null };
      let answer;
      try {
        answer = await core.env.mutate(() =>
          core.env.helper.call("pool.replaceMirrorDisk", {
            pool: this.#hostName(current),
            member,
            device: { busId, partition: "whole" },
            confirmation,
          }),
        );
      } catch (error) {
        // A refusal before any command writes no entry; a command that failed or timed out does.
        if (commandRan(error)) audit({ ok: false, message: error.message });
        throw this.#failed(flow, error, "replace-failed");
      }
      if (!answer.ok || answer.vdevGuid === null) {
        const message = answer.message ?? "The disk could not be replaced.";
        audit({ ok: false, message });
        flow.activity = { status: "failed", message };
        throw new MirrorDiskError("replace-failed", message);
      }
      this.#stored(current, answer.vdevGuid, flow, busId, {});
      audit({ ok: true });
    });
    return this.#afterChange(poolId, "replace", member);
  }

  markLost(poolId: string, vdevGuid: string): void {
    const { core } = this.#deps;
    const { db } = core;
    const pool = getPool(db, poolId);
    if (pool === undefined) throw new MirrorDiskLostError("not-found", "There is no such pool.");
    const stored = listPoolMembers(db, poolId);
    const target = stored.find((member) => member.vdevGuid === vdevGuid);
    if (target === undefined) throw new MirrorDiskLostError("not-found", "The pool has no such disk.");
    const onNoDisk = stored.filter((member) => member.diskId === null);
    const incomplete =
      pool.problemCode === "pool-incomplete" && onNoDisk.length === 1 && onNoDisk[0] === target && target.missingSince === null;
    if (!incomplete || !markMemberLost(db, poolId, vdevGuid, core.now())) {
      throw new MirrorDiskLostError("not-incomplete", "Only a mirrored pool whose other disk was never added can be marked lost.");
    }
    setPoolProblem(db, poolId, { code: "pool-degraded", message: degradedMessageOf(db, poolId, new Set([vdevGuid])), at: core.now() });
    const present = stored.find((member) => member !== target);
    const from =
      present === undefined ? "" : ` It now wakes degraded from ${memberLabel(db, present)} until a new mirror disk replaces it.`;
    core.audit.record({
      action: "mirror-disk-lost",
      ...poolAuditSubject(db, pool),
      result: "succeeded",
      detail: `Marked the other disk of pool ${pool.name} (GUID ${pool.guid}, vdev GUID ${vdevGuid}) lost; it was never added, and anything newer on it is gone.${from}`,
    });
    core.emitPool(poolId);
  }

  /** The flow as the API shows it, read from the host and the stored members now. */
  async #compose(pool: PoolRow, mode: MirrorDiskMode, member: string | null, askedBusId: string | null): Promise<MirrorDiskChange> {
    const { core, status, preparations } = this.#deps;
    await status.fresh(pool.id);
    const view = status.view(pool.id);
    const flow = this.#flowFor(pool.id, mode, member);
    const stored = listPoolMembers(core.db, pool.id);
    const leavingRow = mode === "replace" ? stored.find((candidate) => candidate.vdevGuid === member) : undefined;
    // Once the resilver ended, ZFS detached the side that left and its member is gone: the flow still says which it was.
    const left = leavingRow === undefined && flow?.newVdevGuid != null ? flow.leaving : null;
    if (mode === "replace" && leavingRow === undefined && left === null)
      throw new MirrorDiskError("not-found", "The pool has no such disk.");
    const newVdevGuid = flow?.newVdevGuid ?? pendingMember(stored, view, leavingRow)?.vdevGuid ?? null;
    const stayingRow = stayingOf(stored, leavingRow, newVdevGuid);
    const devices = await this.#devices();
    const [staying, leaving] = await Promise.all([
      this.#side(stayingRow, view, devices),
      leavingRow === undefined ? null : this.#side(leavingRow, view, devices),
    ]);
    let busId = flow?.busId ?? askedBusId;
    if (newVdevGuid !== null && busId === null) busId = busIdOf(newVdevGuid, view, devices);
    const running = flow?.activity?.status === "running";
    let step: MirrorDiskStep = newVdevGuid !== null ? "add" : running ? "attach" : "pick";
    let preparation: DiskPreparation | null = null;
    if (busId !== null) {
      if (step === "add") preparations.noteAttached(busId, pool.guid);
      preparation = await preparations.get(busId).catch((error: unknown) => {
        throw toMirrorDiskError(error);
      });
      if (step === "pick") step = isWipedEmpty(preparation) ? "attach" : "wipe";
    }
    // At Add disk the resilver is this flow's own, and the Pool is a Mirror already; its new disk is found only while
    // the Pool is imported.
    const blocked =
      step === "add"
        ? busId === null && !isPoolImported(pool, core.presence.snapshot)
          ? "asleep"
          : null
        : running
          ? null
          : this.#block(pool, mode);
    const candidates = step === "pick" && blocked === null ? await this.#candidates(staying.sizeBytes) : [];
    const leavingSide =
      leaving === null || leavingRow === undefined ? left : { ...leaving, diskFate: diskFateOf(this.#deps.core, pool.id, leavingRow) };
    if (flow !== undefined && leavingSide !== null) flow.leaving = leavingSide;
    return {
      poolId: pool.id,
      poolName: pool.name,
      mode,
      step,
      blocked,
      staying,
      leaving: leavingSide,
      candidates,
      busId,
      preparation,
      activity: flow?.activity ?? null,
      newVdevGuid,
    };
  }

  /** After Attach or Replace: the Pool's listing and status read again at once, so its `upkeep` lease holds it awake. */
  async #afterChange(poolId: string, mode: MirrorDiskMode, member: string | null): Promise<MirrorDiskChange> {
    const { core, status } = this.#deps;
    await core.presence.refresh();
    await status.read(poolId);
    core.emitPool(poolId);
    return this.#compose(this.#pool(poolId), mode, member, null);
  }

  /** The new side is stored on no Disk, until Add disk links it; Add a mirror disk makes the Pool a Mirror. */
  #stored(pool: PoolRow, vdevGuid: string, flow: Flow, busId: string, options: { readonly layout?: "mirror" }): void {
    const { core, status, preparations } = this.#deps;
    core.db.transaction((tx) => {
      if (options.layout !== undefined) setPoolLayout(tx, pool.id, options.layout, core.now());
      addPoolMember(tx, pool.id, { diskId: null, vdevGuid, partitionUuid: null, partitionNumber: null, wholeDisk: true });
    });
    flow.newVdevGuid = vdevGuid;
    flow.activity = null;
    preparations.noteAttached(busId, pool.guid);
    // ZFS resilvers onto the new side now: held awake until a status read shows it ended.
    status.expectResilver(pool.id);
  }

  /** A failure of Attach or Replace: the host's shows on the step, a refusal leaves the step as it was. */
  #failed(flow: Flow, error: unknown, code: "attach-failed" | "replace-failed"): unknown {
    if (commandRan(error)) {
      flow.activity = { status: "failed", message: error.message };
      return new MirrorDiskError(code, error.message, { cause: error });
    }
    const refusal = toMirrorDiskError(error);
    const unavailable = refusal instanceof MirrorDiskError && refusal.code === "helper-unavailable";
    flow.activity = unavailable ? { status: "failed", message: refusal.message } : null;
    return refusal;
  }

  /** The `mirror-disk-replace` entry: the Pool, the side that left, the new disk by what can't be looked up later. */
  #replaceAudit(
    pool: PoolRow,
    leaving: PoolMemberRow,
    device: UsbDevice,
    confirmation: ConfirmationArgument,
  ): (outcome: { readonly ok: true } | { readonly ok: false; readonly message: string }) => void {
    const { core } = this.#deps;
    const leavingDisk = leaving.diskId === null ? undefined : getDisk(core.db, leaving.diskId);
    const subject = poolAuditSubject(core.db, pool);
    const disk = leavingDisk === undefined ? subject.disk : { id: leavingDisk.id, name: leavingDisk.label };
    const left = `${leavingDisk === undefined ? "the missing disk" : leavingDisk.label} (vdev GUID ${leaving.vdevGuid ?? "unknown"})`;
    const size = device.sizeBytes === null ? "unknown size" : formatBytes(device.sizeBytes);
    const added = `USB disk ${device.model ?? device.product} (${size}) on USB port ${device.busId}, fingerprint ${device.fingerprint}`;
    const what = `${left} in pool ${pool.name} (GUID ${pool.guid}) with ${added}`;
    const confirmed = `Confirmation ${confirmation.id}.`;
    return (outcome) => {
      const detail = outcome.ok ? `Replaced ${what}. ${confirmed}` : `Replacing ${what} failed: ${outcome.message} ${confirmed}`;
      core.audit.record({
        action: "mirror-disk-replace",
        pool: { id: pool.id, name: pool.name },
        ...(disk === undefined ? {} : { disk }),
        result: outcome.ok ? "succeeded" : "failed",
        detail,
      });
    };
  }

  /**
   * The new disk: wiped by its preparation and empty, and at least as large as the side that stays. Answers it as the
   * host lists it.
   */
  async #checkNewDisk(busId: string, staying: PoolMemberRow | undefined): Promise<UsbDevice> {
    const preparation = await this.#deps.preparations.get(busId).catch((error: unknown) => {
      throw toMirrorDiskError(error);
    });
    const devices = await this.#devices();
    const device = devices.find((candidate) => candidate.busId === busId);
    if (device === undefined || preparation.diskGone) throw new MirrorDiskError("not-prepared", "The USB disk is gone.");
    if (!isWipedEmpty(preparation)) {
      throw new MirrorDiskError("not-prepared", "The disk isn't wiped by this flow. Wipe it first.");
    }
    const needed = staying === undefined ? null : await this.#measure(staying, devices);
    const size = device.sizeBytes ?? preparation.disk?.sizeBytes ?? null;
    if (needed !== null && size !== null && size < needed) {
      throw new MirrorDiskError("too-small", `The disk is smaller than the pool (${formatBytes(needed)}).`);
    }
    return device;
  }

  /** Pick's disks: Prepare's, each smaller than the side that stays disabled. */
  async #candidates(neededBytes: number | null): Promise<MirrorDiskCandidate[]> {
    const candidates = await this.#deps.preparations.candidates().catch((error: unknown) => {
      throw toMirrorDiskError(error);
    });
    return candidates.map((candidate) => ({
      ...candidate,
      tooSmall: neededBytes !== null && candidate.sizeBytes !== null && candidate.sizeBytes < neededBytes,
    }));
  }

  async #side(row: PoolMemberRow | undefined, view: PoolStatusView | null, devices: readonly UsbDevice[]): Promise<MirrorDiskSide> {
    const { db } = this.#deps.core;
    if (row === undefined) return { vdevGuid: "", diskId: null, diskLabel: null, missing: true, sizeBytes: null };
    const listed = view?.members.find((member) => member.vdevGuid === row.vdevGuid);
    const missing = row.missingSince !== null || (listed !== undefined && (listed.device === null || listed.state === "unavailable"));
    return {
      vdevGuid: row.vdevGuid ?? "",
      diskId: row.diskId,
      diskLabel: row.diskId === null ? null : (getDisk(db, row.diskId)?.label ?? null),
      missing,
      sizeBytes: missing ? null : await this.#measure(row, devices),
    };
  }

  /** The size of a member's Partition, or of its Whole disk, as `disk.readLayout` reads it; null when it can't be read. */
  async #measure(row: PoolMemberRow, devices: readonly UsbDevice[]): Promise<number | null> {
    const disk = row.diskId === null ? undefined : getDisk(this.#deps.core.db, row.diskId);
    if (disk === undefined) return null;
    const found = findDisk(disk, devices);
    if (found.kind !== "found") return null;
    let layout;
    try {
      ({ layout } = await this.#deps.core.env.helper.call("disk.readLayout", { busId: found.busId }));
    } catch {
      return null;
    }
    if (row.wholeDisk === true || (row.partitionUuid === null && row.partitionNumber === null)) return layout.sizeBytes;
    const partition = layout.partitions.find((candidate) =>
      row.partitionUuid !== null
        ? candidate.uuid.toLowerCase() === row.partitionUuid.toLowerCase()
        : candidate.number === row.partitionNumber,
    );
    return partition?.sizeBytes ?? null;
  }

  async #devices(): Promise<UsbDevice[]> {
    try {
      return (await this.#deps.core.env.helper.call("usb.list", {})).devices;
    } catch (error) {
      throw toMirrorDiskError(error);
    }
  }

  /** The first reason the flow can't go on now, in the order the server checks them (devices spec). */
  #block(pool: PoolRow, mode: MirrorDiskMode): MirrorDiskBlock | null {
    const { core, status } = this.#deps;
    if (!isPoolImported(pool, core.presence.snapshot)) return "asleep";
    if (isPoolReadOnly(pool, core.presence.snapshot)) return "read-only";
    if (core.leases.holders(pool.id, "run").length > 0) return "run-active";
    if (status.runningKind(pool.id) === "resilver") return "resilvering";
    if (mode === "add" ? pool.layout !== "single" : pool.layout !== "mirror") return "wrong-layout";
    return null;
  }

  #requireUnblocked(pool: PoolRow, mode: MirrorDiskMode): void {
    const block = this.#block(pool, mode);
    if (block !== null) throw new MirrorDiskError(block, blockMessages[block](mode));
  }

  #pool(poolId: string): PoolRow {
    const pool = getPool(this.#deps.core.db, poolId);
    if (pool === undefined) throw new MirrorDiskError("not-found", "There is no such pool.");
    return pool;
  }

  /** The name the host imported the Pool under. */
  #hostName(pool: PoolRow): string {
    return importedPool(this.#deps.core.presence.snapshot, pool.guid)?.name ?? pool.name;
  }

  /** This server's flow of the Pool, when it is this mode's (and this member's). */
  #flowFor(poolId: string, mode: MirrorDiskMode, member: string | null): Flow | undefined {
    const flow = this.#flows.get(poolId);
    return flow?.mode === mode && (mode === "add" || flow.member === member) ? flow : undefined;
  }

  /** The flow Attach or Replace goes on with: started, or begun now, keeping a `hand` lease already held. */
  #flow(poolId: string, mode: MirrorDiskMode, member: string | null): Flow {
    const existing = this.#flowFor(poolId, mode, member);
    if (existing !== undefined) return existing;
    const known = this.#flows.get(poolId);
    const flow: Flow = { mode, member, busId: null, newVdevGuid: null, activity: null, leaseId: known?.leaseId ?? null, leaving: null };
    this.#flows.set(poolId, flow);
    return flow;
  }

  #release(poolId: string, flow: Flow): void {
    if (flow.leaseId === null) return;
    const { leaseId } = flow;
    flow.leaseId = null;
    // A sleep or a destroy may have ended it already.
    if (this.#deps.core.leases.holders(poolId, "hand").includes(HOLDER)) this.#deps.core.leases.release(leaseId);
  }
}

/**
 * The new side Attach or Replace stored, which Add disk hasn't linked yet: a member on no Disk that isn't missing and
 * isn't the side that leaves, which the imported Pool lists with a device.
 */
function pendingMember(
  stored: readonly PoolMemberRow[],
  view: PoolStatusView | null,
  leaving: PoolMemberRow | undefined,
): PoolMemberRow | undefined {
  return stored.find(
    (member) =>
      member !== leaving &&
      member.diskId === null &&
      member.missingSince === null &&
      member.vdevGuid !== null &&
      view?.members.some((listed) => listed.vdevGuid === member.vdevGuid && listed.device !== null) === true,
  );
}

/** The side that stays: not the one that leaves nor the new one, on a Disk when one is. */
function stayingOf(
  stored: readonly PoolMemberRow[],
  leaving: PoolMemberRow | undefined,
  newVdevGuid: string | null,
): PoolMemberRow | undefined {
  const others = stored.filter((member) => member !== leaving && (newVdevGuid === null || member.vdevGuid !== newVdevGuid));
  return others.find((member) => member.diskId !== null && member.missingSince === null) ?? others[0];
}

/** The USB disk of a leaf the Pool's status lists, by its kernel name. */
function busIdOf(vdevGuid: string, view: PoolStatusView | null, devices: readonly UsbDevice[]): string | null {
  const device = view?.members.find((member) => member.vdevGuid === vdevGuid)?.device ?? null;
  if (device === null) return null;
  return devices.find((candidate) => candidate.blockDevices.includes(device))?.busId ?? null;
}

/** What devices 0011's rule does to the leaving side's Disk: kept while it holds another Pool, else forgotten. */
function diskFateOf(core: DevicesCore, poolId: string, leaving: PoolMemberRow): "kept" | "forgotten" | null {
  if (leaving.diskId === null) return null;
  return poolsOfDisk(core.db, leaving.diskId).some((pool) => pool.id !== poolId) ? "kept" : "forgotten";
}

/** The disk was wiped by its preparation and nothing was written on it since: Attach or Replace can use it whole. */
function isWipedEmpty(preparation: DiskPreparation): boolean {
  return preparation.beingPrepared && preparation.step === "partitions" && preparation.addition === null;
}

/** A refusal or a failure as its route answers it, a `MirrorDiskError`; anything else is answered as it is (500). */
export function toMirrorDiskError(error: unknown): unknown {
  if (error instanceof MirrorDiskError) return error;
  const options = { cause: error };
  if (error instanceof PreparationError) {
    switch (error.code) {
      case "target-in-use":
      case "target-system":
      case "helper-unavailable":
      case "confirmation-required":
      case "confirmation-mismatch":
      case "confirmation-expired":
      case "confirmation-stale":
        return new MirrorDiskError(error.code, error.message, options);
      default:
        return new MirrorDiskError("not-prepared", error.message, options);
    }
  }
  if (error instanceof HelperUnavailable) return new MirrorDiskError("helper-unavailable", "The helper cannot be reached.", options);
  if (error instanceof HelperError) {
    if (error.code === "NotAllowed") {
      const reason = error.reason;
      if (reason === "target-in-use" || reason === "target-system") return new MirrorDiskError(reason, error.message, options);
      const confirmationReason = confirmationReasons.find((candidate) => candidate === reason);
      if (confirmationReason !== undefined) return new MirrorDiskError(confirmationReason, error.message, options);
      if (reason === "unsupported-layout") return new MirrorDiskError("wrong-layout", error.message, options);
      // The helper checks again that the Pool is not open read-only (devices 0012).
      if (reason === "pool-read-only") return new MirrorDiskError("read-only", error.message, options);
      // With no reason the helper refused the disk as not being prepared (its `diskBeingPrepared` guard).
      return new MirrorDiskError("not-prepared", error.message, options);
    }
    // The host has no such pool imported: it was exported or pulled since the checks.
    if (error.code === "NotFound") return new MirrorDiskError("asleep", error.message, options);
  }
  return error;
}
