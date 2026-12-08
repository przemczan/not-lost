import type {
  AddPreparedDiskBody,
  ConfirmationArgument,
  CreatedPool,
  CreatePoolsBody,
  DestroyPreparedPoolBody,
  DiskAddition,
  DiskPreparation,
  HelperResult,
  HostDiskLayout,
  HostPartition,
  LayoutSummary,
  PreparationActivity,
  PreparationBlock,
  PreparationCandidate,
  PreparationPool,
  PreparationStep,
  WipeDiskBody,
  WipeGoes,
  WritePartitionsBody,
} from "@notlost/contracts";
import { getPoolByGuid, listDisks, listPools, type Db } from "@notlost/core";
import { HelperError, HelperUnavailable } from "../../helper/index.ts";
import type { AuditLog } from "../audit/audit-log.ts";
import { formatBytes } from "../datasets/bytes.ts";
import type { Additions } from "./addition.ts";
import { commandRan } from "./errors.ts";
import type { OperationQueue } from "./operation-queue.ts";
import type { OperationEnv } from "./operations.ts";
import { isAddedDisk, type UsbDevice } from "./recognition.ts";
import { DiskError, PreparationError, type DiskPreparations } from "./types.ts";

export interface PreparationDeps extends Pick<OperationEnv, "helper" | "mutate"> {
  readonly db: Db;
  readonly queue: OperationQueue;
  readonly audit: Pick<AuditLog, "record">;
  readonly additions: Pick<Additions, "start" | "confirm" | "get" | "onChange">;
  /** A prepared disk was added: it sleeps as its setting says. */
  readonly onDiskAdded: (diskId: string) => void;
}

/** A pool as the host lists it, importable or imported. */
type ListedPool = HelperResult<"pool.listImportable">["pools"][number] | HelperResult<"pool.listImported">["pools"][number];

/** What the host says about the disk, read again for every view and after every step. */
interface HostRead {
  /** Null when the host no longer lists the disk. */
  readonly device: UsbDevice | null;
  /** Null when the disk is gone, or holds pools the helper no longer knows it created (it restarted). */
  readonly layout: HostDiskLayout | null;
  readonly beingPrepared: boolean;
  readonly createdPools: readonly CreatedPool[];
  /** Pools imported on the disk that have no Pool row and that the helper doesn't list as created: left by a helper restart. */
  readonly orphanPools: readonly CreatedPool[];
  /** The added Pool a mirror disk flow attached the disk to, imported on it: Add disk links its new member. */
  readonly attachedPools: readonly CreatedPool[];
  readonly poolsFound: readonly string[];
  readonly takenPoolNames: readonly string[];
}

/** A Pool row as this preparation keeps it: the host's created pools decide what is `created`. */
interface Row {
  readonly partition: number | "whole";
  readonly sizeBytes: number;
  readonly name: string | null;
  readonly status: PreparationPool["status"];
  readonly message: string | null;
}

/** One disk's preparation, in memory by bus id. */
interface Preparation {
  readonly busId: string;
  read: HostRead | null;
  wiped: DiskPreparation["wiped"];
  /** The user chose Whole disk; null before Partitions, or when this server didn't see it chosen. */
  wholeDisk: boolean | null;
  /** Null when this server didn't write the partitions: the rows are read from the layout instead. */
  rows: Row[] | null;
  activity: PreparationActivity | null;
  /** Add disk was asked for; the addition is set once started. */
  adding: boolean;
  additionId: string | null;
  /** The GUIDs Add disk confirms: the pools this preparation created. */
  ownGuids: ReadonlySet<string>;
  /** The GUIDs of the added Pools a mirror disk flow attached this disk to (`noteAttached`). */
  attachedGuids: ReadonlySet<string>;
}

const MiB = 1024 * 1024;
/** GPT keeps the first MiB (alignment) and 33 sectors at the end (the backup table). */
const GPT_OVERHEAD_BYTES = MiB + 33 * 512;
/** Signature types that are a partition table rather than a file system. */
const TABLE_SIGNATURES: ReadonlySet<string> = new Set(["gpt", "PMBR", "dos"]);
const ZFS_MEMBER = "zfs_member";

const usbKey = (busId: string): string => `usb:${busId}`;

/**
 * Prepare a disk (devices 0006): Pick a disk, Wipe, Partitions, Pools, Add disk. Every step runs on the disk's
 * `usb:<busId>` queue. The preparations live in memory by bus id, but the step to go on at is read from the host each
 * time, so a server restart, a helper restart or an unplugged disk shows as it is.
 */
export class Preparations implements DiskPreparations {
  readonly #deps: PreparationDeps;
  readonly #preparations = new Map<string, Preparation>();
  readonly #listeners = new Set<(preparation: DiskPreparation) => void>();

  constructor(deps: PreparationDeps) {
    this.#deps = deps;
    deps.additions.onChange((addition) => {
      this.#onAddition(addition);
    });
  }

  onChange(listener: (preparation: DiskPreparation) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async candidates(): Promise<PreparationCandidate[]> {
    const devices = await this.#devices();
    const disks = listDisks(this.#deps.db);
    return Promise.all(
      devices.map(async (device): Promise<PreparationCandidate> => {
        const base = {
          busId: device.busId,
          vendor: device.vendor,
          product: device.product,
          serial: device.serial,
          model: device.model,
          sizeBytes: device.sizeBytes,
        };
        const added = disks.find((disk) => isAddedDisk(disk, device));
        if (added !== undefined) return { ...base, layout: null, blocked: { reason: "added", diskId: added.id, label: added.label } };
        return this.#deps.queue.run(usbKey(device.busId), async () => {
          const { candidate, sized } = await this.#readCandidate(device);
          return { ...base, ...sized, ...candidate };
        });
      }),
    );
  }

  /** Reads one disk's layout, binding it first if needed and unbinding it again unless it is being prepared here. */
  async #readCandidate(device: UsbDevice): Promise<{
    candidate: Pick<PreparationCandidate, "layout" | "blocked">;
    sized: Partial<Pick<PreparationCandidate, "model" | "sizeBytes">>;
  }> {
    const { helper, mutate } = this.#deps;
    const { busId } = device;
    let boundByUs = false;
    try {
      if (!device.bound) {
        await mutate(() => helper.call("usb.bind", { busId }));
        boundByUs = true;
      }
      const [read, pools] = await Promise.all([helper.call("disk.readLayout", { busId }), this.#listedPools()]);
      const listed = (await this.#devices()).find((candidate) => candidate.busId === busId) ?? device;
      return {
        candidate: { layout: summarize(read.layout, poolsOnDevice(pools, listed)), blocked: null },
        sized: { model: listed.model, sizeBytes: listed.sizeBytes ?? read.layout.sizeBytes },
      };
    } catch (error) {
      const blocked = blockOf(error);
      if (blocked === null) throw toPreparationError(error);
      return { candidate: { layout: null, blocked }, sized: {} };
    } finally {
      if (boundByUs && !this.#preparations.has(busId)) await mutate(() => helper.call("usb.unbind", { busId })).catch(() => undefined);
    }
  }

  /**
   * Add a mirror disk or Replace attached this disk, being prepared, to the added Pool with this GUID (devices spec): the
   * Pool holds the disk now, so it is in use, and Add disk goes on to link the Pool's new member.
   */
  noteAttached(busId: string, poolGuid: string): void {
    const preparation = this.#preparation(busId);
    preparation.attachedGuids = new Set([...preparation.attachedGuids, poolGuid]);
  }

  async get(busId: string): Promise<DiskPreparation> {
    const preparation = this.#preparation(busId);
    // A step is running: what it last read, so the view never waits for it.
    if (preparation.activity?.status === "running") return this.#compose(preparation);
    return this.#deps.queue.run(usbKey(busId), async () => {
      await this.#refresh(preparation);
      return this.#compose(preparation);
    });
  }

  wipe(busId: string, body: WipeDiskBody): Promise<DiskPreparation> {
    const preparation = this.#preparation(busId);
    return this.#step(preparation, "wipe", async () => {
      const read = await this.#refresh(preparation);
      const device = requireDevice(read);
      const { confirmation } = body;
      let answer;
      try {
        answer = await this.#deps.helper.call("disk.wipe", { busId, confirmation });
      } catch (error) {
        // A refusal before any command writes no entry; a command that failed or timed out does.
        if (!commandRan(error)) throw error;
        this.#auditWipe(device, confirmation, { ok: false, message: error.message, goes: null });
        throw new PreparationError("wipe-failed", error.message, { cause: error });
      }
      if (!answer.ok) {
        const message = answer.message ?? "The disk could not be wiped.";
        this.#auditWipe(device, confirmation, { ok: false, message, goes: answer.goes });
        throw new PreparationError("wipe-failed", message);
      }
      this.#auditWipe(device, confirmation, { ok: true, goes: answer.goes });
      preparation.wiped = { partitions: answer.goes.partitions.length, pools: [...answer.goes.pools] };
      preparation.wholeDisk = null;
      preparation.rows = null;
      preparation.ownGuids = new Set();
      preparation.attachedGuids = new Set();
    });
  }

  writePartitions(busId: string, body: WritePartitionsBody): Promise<DiskPreparation> {
    const preparation = this.#preparation(busId);
    return this.#step(preparation, "partitions", async () => {
      const read = await this.#refresh(preparation);
      const layout = requirePrepared(read);
      if (!isEmpty(layout)) {
        throw new PreparationError("not-prepared", "The disk has partitions already. Start again to wipe it once more.");
      }
      if ("layout" in body) {
        // Whole disk: `zpool create` writes its own table, so nothing is written now.
        preparation.wholeDisk = true;
        preparation.rows = [{ partition: "whole", sizeBytes: layout.sizeBytes, name: null, status: "waiting", message: null }];
        return;
      }
      checkSizes(body.partitions, layout.sizeBytes);
      let written;
      try {
        written = await this.#deps.mutate(() => this.#deps.helper.call("disk.writePartitionTable", { busId, partitions: body.partitions }));
      } catch (error) {
        const refusal = toPreparationError(error);
        if (refusal.code === "helper-unavailable" || isTargetRefusal(error)) throw refusal;
        throw new PreparationError("partitions-failed", refusal.message, { cause: error });
      }
      preparation.wholeDisk = false;
      preparation.rows = written.partitions.map((partition) => ({
        partition: partition.number,
        sizeBytes: partition.sizeBytes,
        name: null,
        status: "waiting",
        message: null,
      }));
    });
  }

  /**
   * Back from Pools to Partitions while no pool is created. Whole disk wrote nothing, so only the choice goes; written
   * partitions stay on the disk until a wipe, so they are refused.
   */
  backToPartitions(busId: string): Promise<DiskPreparation> {
    const preparation = this.#preparation(busId);
    return this.#step(preparation, "partitions", async () => {
      const read = await this.#refresh(preparation);
      const layout = requirePrepared(read);
      if (read.createdPools.length > 0) {
        throw new PreparationError("not-prepared", "A pool is created on the disk already. Back out destroys it first.");
      }
      if (!isEmpty(layout)) {
        throw new PreparationError("not-prepared", "The partitions are written on the disk. Wipe it again to choose others.");
      }
      preparation.wholeDisk = null;
      preparation.rows = null;
    });
  }

  createPools(busId: string, body: CreatePoolsBody): Promise<DiskPreparation> {
    const preparation = this.#preparation(busId);
    const names = body.pools.map((pool) => pool.name);
    const twice = names.find((name, index) => names.indexOf(name) !== index);
    if (twice !== undefined) return Promise.reject(new PreparationError("duplicate-name", `Two pools are named ${twice}.`));
    return this.#step(preparation, "pools", async () => {
      const read = await this.#refresh(preparation);
      requirePrepared(read);
      const rows = this.#rows(preparation);
      const created = new Map(read.createdPools.map((pool) => [pool.name, pool]));
      const wanted = body.pools.filter((pool) => {
        const row = rows.find((candidate) => candidate.partition === pool.partition);
        if (row === undefined) throw new PreparationError("not-prepared", `The disk has no partition ${String(pool.partition)}.`);
        return row.status !== "created";
      });
      const taken = wanted.find((pool) => read.takenPoolNames.includes(pool.name) && !created.has(pool.name));
      if (taken !== undefined) throw new PreparationError("name-taken", `A pool named ${taken.name} is already on this host.`);
      // The rows as they are now, named as asked; a created one keeps its name.
      preparation.rows = rows.map((row) => {
        const asked = wanted.find((pool) => pool.partition === row.partition);
        return asked === undefined ? row : { ...row, name: asked.name, status: "waiting", message: null };
      });
      this.#emit(preparation);
      for (const pool of wanted) await this.#createPool(preparation, pool);
      const failed = (preparation.rows ?? []).filter((row) => row.status === "failed");
      if (failed.length > 0) {
        await this.#refresh(preparation);
        preparation.activity = {
          step: "pools",
          status: "failed",
          message: failed.length === 1 ? (failed[0]?.message ?? null) : `${String(failed.length)} pools could not be created.`,
        };
      }
    });
  }

  async #createPool(preparation: Preparation, pool: CreatePoolsBody["pools"][number]): Promise<void> {
    const { busId } = preparation;
    this.#setRow(preparation, pool.partition, { status: "creating", message: null });
    try {
      const answer = await this.#deps.mutate(() =>
        this.#deps.helper.call("pool.create", { name: pool.name, device: { busId, partition: pool.partition } }),
      );
      preparation.ownGuids = new Set([...preparation.ownGuids, answer.pool.guid]);
      const read = preparation.read;
      if (read !== null) {
        preparation.read = {
          ...read,
          createdPools: [...read.createdPools, { name: answer.pool.name, guid: answer.pool.guid }],
          takenPoolNames: [...new Set([...read.takenPoolNames, answer.pool.name])].toSorted(),
        };
      }
      this.#setRow(preparation, pool.partition, { status: "created", message: null });
    } catch (error) {
      this.#setRow(preparation, pool.partition, { status: "failed", message: poolFailure(pool.name, error) });
    }
  }

  destroyPool(busId: string, body: DestroyPreparedPoolBody): Promise<DiskPreparation> {
    const preparation = this.#preparation(busId);
    return this.#step(preparation, "pools", async () => {
      const read = await this.#refresh(preparation);
      requireDevice(read);
      const target = createdWithoutPool(this.#deps.db, read).find((pool) => pool.name === body.pool);
      if (target === undefined) {
        throw new PreparationError("not-created-here", `Pool ${body.pool} wasn't created by this preparation, or is added already.`);
      }
      const { confirmation } = body;
      let answer;
      try {
        answer = await this.#deps.helper.call("pool.destroy", { pool: target.name, confirmation });
      } catch (error) {
        if (!commandRan(error)) throw error;
        this.#auditDestroy(read, target, confirmation, { ok: false, message: error.message });
        throw new PreparationError("destroy-failed", error.message, { cause: error });
      }
      if (!answer.ok) {
        const message = answer.message ?? `Pool ${target.name} could not be destroyed.`;
        this.#auditDestroy(read, target, confirmation, { ok: false, message });
        throw new PreparationError("destroy-failed", message);
      }
      this.#auditDestroy(read, target, confirmation, { ok: true });
      const ownGuids = new Set(preparation.ownGuids);
      ownGuids.delete(target.guid);
      preparation.ownGuids = ownGuids;
      if (preparation.rows !== null) {
        preparation.rows = preparation.rows.map((row) => (row.name === target.name ? { ...row, status: "waiting", message: null } : row));
      }
    });
  }

  async add(busId: string, body: AddPreparedDiskBody): Promise<DiskPreparation> {
    const preparation = this.#preparation(busId);
    const read = await this.#deps.queue.run(usbKey(busId), () => this.#refresh(preparation));
    requireDevice(read);
    // This preparation's pools, and after a helper restart the pools it left on the disk (Go on to Add disk).
    const own = [...createdWithoutPool(this.#deps.db, read), ...read.orphanPools, ...read.attachedPools];
    preparation.ownGuids = new Set([...preparation.ownGuids, ...own.map((pool) => pool.guid)]);
    preparation.adding = true;
    preparation.additionId = null;
    try {
      preparation.additionId = await this.#deps.additions.start({ busId, label: body.label });
    } catch (error) {
      preparation.adding = false;
      throw toPreparationError(error);
    }
    preparation.activity = null;
    const addition = this.#deps.additions.get(preparation.additionId);
    if (addition !== null) this.#onAddition(addition);
    return this.#compose(preparation);
  }

  /** Follows the addition this preparation started: confirms the pools it finds when they are all this preparation's. */
  #onAddition(addition: DiskAddition): void {
    const preparation = this.#preparations.get(addition.busId);
    if (preparation?.adding !== true) return;
    if (preparation.additionId !== null && preparation.additionId !== addition.additionId) return;
    preparation.additionId = addition.additionId;
    if (addition.status === "found" && addition.pools.every((pool) => preparation.ownGuids.has(pool.guid))) {
      void this.#deps.additions.confirm(addition.additionId).catch(() => undefined);
    }
    if (addition.status === "added" && addition.diskId !== null) this.#deps.onDiskAdded(addition.diskId);
    this.#emit(preparation);
  }

  /** Runs a step on the disk's queue: `running` while it runs, `failed` with the message when it throws. */
  #step(preparation: Preparation, step: PreparationActivity["step"], work: () => Promise<void>): Promise<DiskPreparation> {
    return this.#deps.queue.run(usbKey(preparation.busId), async () => {
      this.#activity(preparation, { step, status: "running", message: null });
      try {
        await work();
      } catch (error) {
        const failure = toPreparationError(error);
        // A refusal before the step started leaves the step as it was; a failure of the host shows on the step.
        const failed = failure.code.endsWith("-failed") || failure.code === "helper-unavailable";
        this.#activity(preparation, failed ? { step, status: "failed", message: failure.message } : null);
        throw failure;
      }
      if (preparation.activity?.status === "running") preparation.activity = null;
      await this.#refresh(preparation).catch(() => undefined);
      this.#emit(preparation);
      return this.#compose(preparation);
    });
  }

  /** Reads the disk from the host, binding it first: a disk being prepared stays bound until it is added. */
  async #refresh(preparation: Preparation): Promise<HostRead> {
    const { db, helper, mutate } = this.#deps;
    const { busId } = preparation;
    let device = (await this.#devices()).find((candidate) => candidate.busId === busId) ?? null;
    const gone: HostRead = {
      device: null,
      layout: null,
      beingPrepared: false,
      createdPools: [],
      orphanPools: [],
      attachedPools: [],
      poolsFound: [],
      takenPoolNames: [],
    };
    if (device === null) {
      preparation.read = gone;
      return gone;
    }
    const found = device;
    const added = listDisks(db).find((disk) => isAddedDisk(disk, found));
    if (added !== undefined) {
      const addition = preparation.additionId === null ? null : this.#deps.additions.get(preparation.additionId);
      if (addition?.status === "added") {
        preparation.read = { ...gone, device };
        return preparation.read;
      }
      throw new PreparationError("already-added", `This disk is added already, as ${added.label}.`);
    }
    try {
      if (!device.bound) {
        await mutate(() => helper.call("usb.bind", { busId }));
        device = (await this.#devices()).find((candidate) => candidate.busId === busId) ?? null;
        if (device === null) {
          preparation.read = gone;
          return gone;
        }
      }
    } catch (error) {
      throw toPreparationError(error);
    }
    const listed = device;
    const pools = await this.#listedPools().catch((error: unknown) => {
      throw toPreparationError(error);
    });
    const takenPoolNames = [...new Set(pools.map((pool) => pool.name))].toSorted();
    const onDisk = poolsOnDevice(pools, listed);
    const attachedPools = onDisk
      .filter((pool) => "health" in pool && preparation.attachedGuids.has(pool.guid))
      .map((pool) => ({ name: pool.name, guid: pool.guid }));
    let layout: HostDiskLayout | null;
    let beingPrepared: boolean;
    let createdPools: CreatedPool[];
    try {
      const answer = await helper.call("disk.readLayout", { busId });
      ({ layout, beingPrepared } = answer);
      createdPools = answer.createdPools;
    } catch (error) {
      const orphans = orphansOf(db, onDisk, []);
      // The helper restarted after Pools were created, or a mirror disk flow attached the disk to an added Pool: they
      // hold the disk, so it is in use, and only Add disk goes on.
      if (!(isTargetRefusal(error, "target-in-use") && (orphans.length > 0 || attachedPools.length > 0))) throw toPreparationError(error);
      layout = null;
      beingPrepared = false;
      createdPools = [];
    }
    const read: HostRead = {
      device: listed,
      layout,
      beingPrepared,
      createdPools,
      orphanPools: beingPrepared ? [] : orphansOf(db, onDisk, createdPools),
      attachedPools,
      poolsFound: [...new Set([...onDisk.map((pool) => pool.name), ...(layout === null ? [] : zfsLabels(layout))])].toSorted(),
      takenPoolNames,
    };
    preparation.read = read;
    return read;
  }

  /** The preparation as the API shows it, from the last read and what this server did. */
  #compose(preparation: Preparation): DiskPreparation {
    const read = preparation.read;
    const addition = preparation.additionId === null ? null : this.#deps.additions.get(preparation.additionId);
    const device = read?.device ?? null;
    const disk =
      device === null
        ? null
        : { vendor: device.vendor, product: device.product, serial: device.serial, model: device.model, sizeBytes: device.sizeBytes };
    const base = {
      busId: preparation.busId,
      disk,
      wiped: preparation.wiped,
      wholeDisk: preparation.wholeDisk === true,
      activity: preparation.activity,
      addition,
      takenPoolNames: [...(read?.takenPoolNames ?? [])],
    };
    if (read === null || device === null) {
      return {
        ...base,
        step: "pick",
        beingPrepared: false,
        startAgain: false,
        diskGone: read !== null,
        partitions: [],
        poolsFound: [],
        pools: [],
        createdPools: [],
      };
    }
    const rows = this.#rows(preparation).map((row) => poolRow(row, [...read.createdPools, ...read.orphanPools]));
    const startAgain =
      !read.beingPrepared && read.attachedPools.length === 0 && (read.orphanPools.length > 0 || preparation.wiped !== null);
    return {
      ...base,
      step: addition !== null ? "add" : stepOf(read, rows),
      beingPrepared: read.beingPrepared,
      startAgain: addition === null && startAgain,
      diskGone: false,
      partitions: [...(read.layout?.partitions ?? [])],
      poolsFound: [...read.poolsFound],
      pools: rows,
      createdPools: createdWithoutPool(this.#deps.db, read),
    };
  }

  /** The Pool rows: the ones this server wrote, else as the layout shows them. */
  #rows(preparation: Preparation): Row[] {
    if (preparation.rows !== null) return preparation.rows;
    const read = preparation.read;
    if (read?.layout === null || read?.layout === undefined || isEmpty(read.layout)) return [];
    return rowsFromLayout(read.layout, [...read.createdPools, ...read.orphanPools]);
  }

  #setRow(preparation: Preparation, partition: Row["partition"], changes: Partial<Row>): void {
    preparation.rows = (preparation.rows ?? this.#rows(preparation)).map((row) =>
      row.partition === partition ? { ...row, ...changes } : row,
    );
    this.#emit(preparation);
  }

  #activity(preparation: Preparation, activity: PreparationActivity | null): void {
    preparation.activity = activity;
    this.#emit(preparation);
  }

  #emit(preparation: Preparation): void {
    if (preparation.read === null) return;
    const view = this.#compose(preparation);
    for (const listener of this.#listeners) listener(view);
  }

  #preparation(busId: string): Preparation {
    let preparation = this.#preparations.get(busId);
    if (preparation === undefined) {
      preparation = {
        busId,
        read: null,
        wiped: null,
        wholeDisk: null,
        rows: null,
        activity: null,
        adding: false,
        additionId: null,
        ownGuids: new Set(),
        attachedGuids: new Set(),
      };
      this.#preparations.set(busId, preparation);
    }
    return preparation;
  }

  async #devices(): Promise<UsbDevice[]> {
    try {
      return (await this.#deps.helper.call("usb.list", {})).devices;
    } catch (error) {
      throw toPreparationError(error);
    }
  }

  async #listedPools(): Promise<ListedPool[]> {
    const { helper } = this.#deps;
    const [importable, imported] = await Promise.all([helper.call("pool.listImportable", {}), helper.call("pool.listImported", {})]);
    return [...importable.pools, ...imported.pools];
  }

  /** The `disk-wipe` entry (platform 0016): the disk by what can't be looked up later, what went, the confirmation. */
  #auditWipe(device: UsbDevice, confirmation: ConfirmationArgument, outcome: WipeOutcome): void {
    const size = device.sizeBytes === null ? "unknown size" : formatBytes(device.sizeBytes);
    const what = `USB disk ${device.model ?? device.product} (${size}) on USB port ${device.busId}, fingerprint ${device.fingerprint}`;
    const confirmed = `Confirmation ${confirmation.id}.`;
    const detail = outcome.ok
      ? `Wiped ${what}: ${wipedSummary(outcome.goes)} removed. ${confirmed}`
      : `Wiping ${what} failed: ${outcome.message}${outcome.goes === null ? "" : ` It was to remove ${wipedSummary(outcome.goes)}.`} ${confirmed}`;
    this.#deps.audit.record({ action: "disk-wipe", result: outcome.ok ? "succeeded" : "failed", detail });
  }

  /** The `pool-destroy` entry: the pool's name and GUID, as it has no Pool row, the disk and the confirmation. */
  #auditDestroy(
    read: HostRead,
    pool: CreatedPool,
    confirmation: ConfirmationArgument,
    outcome: { ok: true } | { ok: false; message: string },
  ): void {
    const device = read.device;
    const where = device === null ? "" : ` on USB disk ${device.model ?? device.product} (USB port ${device.busId})`;
    const what = `pool ${pool.name} (GUID ${pool.guid}), created by Prepare a disk${where}`;
    const confirmed = `Confirmation ${confirmation.id}.`;
    const detail = outcome.ok ? `Destroyed ${what}. ${confirmed}` : `Destroying ${what} failed: ${outcome.message} ${confirmed}`;
    this.#deps.audit.record({ action: "pool-destroy", result: outcome.ok ? "succeeded" : "failed", detail });
  }
}

type WipeOutcome =
  { readonly ok: true; readonly goes: WipeGoes } | { readonly ok: false; readonly message: string; readonly goes: WipeGoes | null };

const counted = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

/** "2 partitions and 1 pool (old-backup)": what a wipe took. */
function wipedSummary(goes: WipeGoes): string {
  const pools = goes.pools.length === 0 ? "" : ` (${goes.pools.join(", ")})`;
  return `${counted(goes.partitions.length, "partition", "partitions")} and ${counted(goes.pools.length, "pool", "pools")}${pools}`;
}

function isTargetRefusal(error: unknown, reason?: "target-in-use" | "target-system"): boolean {
  if (!(error instanceof HelperError) || error.code !== "NotAllowed") return false;
  return reason === undefined ? error.reason === "target-in-use" || error.reason === "target-system" : error.reason === reason;
}

/** A refusal of `disk.readLayout` as Pick a disk shows it; null for anything else. */
function blockOf(error: unknown): PreparationBlock | null {
  if (!(error instanceof HelperError) || error.code !== "NotAllowed") return null;
  if (error.reason === "target-system") return { reason: "target-system" };
  if (error.reason === "target-in-use") return { reason: "target-in-use", message: error.message };
  return null;
}

const confirmationReasons = ["confirmation-required", "confirmation-mismatch", "confirmation-expired", "confirmation-stale"] as const;

/**
 * Why `pool.create` failed, as its Pool row shows it: the helper's or the host's message, with what to do when the
 * pool's folder (`/<name>`, where its root dataset mounts) is taken.
 */
function poolFailure(name: string, error: unknown): string {
  const { message } = toPreparationError(error);
  if (error instanceof HelperError && error.code === "NotAllowed" && error.reason === "folder-not-empty") {
    return `${message.replace(/\.$/u, "")}. Pool ${name} would mount there: pick another name.`;
  }
  return message;
}

/** Everything a step throws reaches its route as a `PreparationError`. */
export function toPreparationError(error: unknown): PreparationError {
  if (error instanceof PreparationError) return error;
  const options = { cause: error };
  if (error instanceof DiskError) {
    switch (error.code) {
      case "label-missing":
      case "label-in-use":
      case "already-added":
      case "not-listed":
      case "helper-unavailable":
        return new PreparationError(error.code, error.message, options);
      default:
        return new PreparationError("not-prepared", error.message, options);
    }
  }
  if (error instanceof HelperUnavailable) return new PreparationError("helper-unavailable", "The helper cannot be reached.", options);
  if (error instanceof HelperError) {
    const reason = error.reason;
    if (error.code === "NotAllowed") {
      if (reason === "target-in-use" || reason === "target-system" || reason === "name-taken") {
        return new PreparationError(reason, error.message, options);
      }
      // `pool.create`: the folder the pool's root dataset would mount at holds files, or is a file.
      if (reason === "folder-not-empty") return new PreparationError("target-in-use", error.message, options);
      const confirmationReason = confirmationReasons.find((candidate) => candidate === reason);
      if (confirmationReason !== undefined) return new PreparationError(confirmationReason, error.message, options);
      // Without a reason: a disk or pool the helper doesn't take as one being prepared.
      return new PreparationError("target-system", error.message, options);
    }
    if (error.code === "NotFound") return new PreparationError("not-found", error.message, options);
    if (error.code === "Busy") return new PreparationError("busy", error.message, options);
    if (error.code === "InvalidArguments") return new PreparationError("invalid-partitions", error.message, options);
  }
  const message = error instanceof Error ? error.message : String(error);
  return new PreparationError("not-prepared", message, options);
}

function requireDevice(read: HostRead): UsbDevice {
  if (read.device === null) throw new PreparationError("not-found", "The USB disk is gone.");
  return read.device;
}

function requirePrepared(read: HostRead): HostDiskLayout {
  requireDevice(read);
  if (!read.beingPrepared || read.layout === null) {
    throw new PreparationError("not-prepared", "The disk isn't being prepared: the helper restarted. Start again from Wipe.");
  }
  return read.layout;
}

function isEmpty(layout: HostDiskLayout): boolean {
  return layout.tableType === null && layout.partitions.length === 0 && layout.signatures.length === 0;
}

/**
 * Checks the sizes against the disk (screens, Prepare a disk): whole MiB, `"rest"` only last, and the fixed sizes
 * within what a GPT leaves of the disk, with room for the rest when it is asked for.
 */
function checkSizes(partitions: Extract<WritePartitionsBody, { partitions: unknown }>["partitions"], diskBytes: number): void {
  const usable = Math.floor(Math.max(0, diskBytes - GPT_OVERHEAD_BYTES) / MiB) * MiB;
  let fixed = 0;
  partitions.forEach((partition, index) => {
    if (partition.sizeBytes === "rest") {
      if (index !== partitions.length - 1)
        throw new PreparationError("invalid-partitions", "Only the last partition can take the rest of the disk.");
      return;
    }
    if (partition.sizeBytes % MiB !== 0) {
      throw new PreparationError("invalid-partitions", `Partition ${String(index + 1)} isn't a whole number of MiB.`);
    }
    fixed += partition.sizeBytes;
  });
  const rest = partitions.at(-1)?.sizeBytes === "rest" ? MiB : 0;
  if (fixed + rest > usable) {
    throw new PreparationError(
      "invalid-partitions",
      `The partitions take ${formatBytes(fixed)}${rest === 0 ? "" : " and the rest"}, more than the disk holds (${formatBytes(usable)}).`,
    );
  }
}

/** The pools listing one of the disk's block devices, importable or imported. */
function poolsOnDevice(pools: readonly ListedPool[], device: UsbDevice): ListedPool[] {
  return pools.filter((pool) => pool.devices.some((name) => device.blockDevices.includes(name)));
}

/** The imported pools on the disk that have no Pool row and that the helper doesn't list as created here. */
function orphansOf(db: Db, onDisk: readonly ListedPool[], createdPools: readonly CreatedPool[]): CreatedPool[] {
  return onDisk
    .filter((pool) => "health" in pool)
    .filter((pool) => getPoolByGuid(db, pool.guid) === undefined && !createdPools.some((created) => created.guid === pool.guid))
    .map((pool) => ({ name: pool.name, guid: pool.guid }));
}

/** The pools the helper says this preparation created that have no Pool row: the only ones Back out may destroy. */
function createdWithoutPool(db: Db, read: HostRead): CreatedPool[] {
  const known = new Set(listPools(db).map((pool) => pool.guid));
  return read.createdPools.filter((pool) => !known.has(pool.guid)).map((pool) => ({ name: pool.name, guid: pool.guid }));
}

function zfsLabels(layout: HostDiskLayout): string[] {
  return layout.partitions.flatMap((partition) =>
    partition.fileSystem === ZFS_MEMBER && partition.label !== null ? [partition.label] : [],
  );
}

/** "2 partitions: ext4, ntfs", "1 ZFS pool: old-backup", as Pick a disk sums a layout up. */
function summarize(layout: HostDiskLayout, pools: readonly ListedPool[]): LayoutSummary {
  const fileSystems = [
    ...layout.partitions.flatMap((partition) => (partition.fileSystem === null ? [] : [partition.fileSystem])),
    ...layout.signatures.map((signature) => signature.type),
  ].filter((type) => type !== ZFS_MEMBER && !TABLE_SIGNATURES.has(type));
  return {
    empty: isEmpty(layout),
    partitions: layout.partitions.length,
    fileSystems: [...new Set(fileSystems)],
    pools: [...new Set([...zfsLabels(layout), ...pools.map((pool) => pool.name)])].toSorted(),
  };
}

/**
 * The rows a layout shows when this server didn't write it: one per Partition, or one Whole disk row when a created
 * pool sits on partition 1 with only ZFS's own partition 9 beside it, as `zpool create` on a whole disk leaves it.
 */
function rowsFromLayout(layout: HostDiskLayout, created: readonly CreatedPool[]): Row[] {
  const nameOn = (partition: HostPartition): string | null =>
    partition.fileSystem === ZFS_MEMBER && partition.label !== null && created.some((pool) => pool.name === partition.label)
      ? partition.label
      : null;
  const first = layout.partitions.find((partition) => partition.number === 1);
  const wholeDisk =
    first !== undefined &&
    nameOn(first) !== null &&
    layout.partitions.some((partition) => partition.number === 9 && partition.fileSystem === null) &&
    layout.partitions.every((partition) => partition.number === 1 || partition.number === 9);
  if (wholeDisk) return [{ partition: "whole", sizeBytes: layout.sizeBytes, name: nameOn(first), status: "created", message: null }];
  return layout.partitions.map((partition) => {
    const name = nameOn(partition);
    return {
      partition: partition.number,
      sizeBytes: partition.sizeBytes,
      name,
      status: name === null ? "waiting" : "created",
      message: null,
    };
  });
}

/** A row as the API shows it: `created`, with its GUID, when the host lists its pool as created; never created otherwise. */
function poolRow(row: Row, created: readonly CreatedPool[]): PreparationPool {
  const pool = row.name === null || row.status === "creating" ? undefined : created.find((candidate) => candidate.name === row.name);
  if (pool !== undefined) return { ...row, status: "created", message: null, guid: pool.guid };
  return { ...row, status: row.status === "created" ? "waiting" : row.status, guid: null };
}

/** The first step not done (devices 0006). */
function stepOf(read: HostRead, rows: readonly PreparationPool[]): PreparationStep {
  if (read.attachedPools.length > 0) return "add";
  if (!read.beingPrepared) return read.orphanPools.length > 0 ? "add" : "wipe";
  if (rows.length === 0) return "partitions";
  return rows.every((row) => row.status === "created") ? "add" : "pools";
}
