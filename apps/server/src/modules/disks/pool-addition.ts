import { randomUUID } from "node:crypto";
import type {
  ConfirmationArgument,
  DestroyedPool,
  HelperResult,
  HostPoolSpace,
  PoolAddition,
  PoolAdditionBlock,
  PoolAdditionExportedPool,
  PoolAdditionSpace,
  PoolSpaceView,
  StartPoolAdditionBody,
} from "@notlost/contracts";
import {
  getDisk,
  getPool,
  getPoolAddition,
  insertPool,
  insertPoolAddition,
  listUnfinishedPoolAdditions,
  updatePoolAddition,
  type DiskRow,
  type PoolAdditionChange,
} from "@notlost/core";
import { HelperUnavailable } from "../../helper/index.ts";
import type { DevicesCore } from "./devices-core.ts";
import { isPoolReadOnly } from "./disk-state.ts";
import { commandRan } from "./errors.ts";
import { poolsOnLayout, spaceBlockOf } from "./layout.ts";
import { poolsOfDisk } from "./links.ts";
import { MIRROR_DISK_HOLDER } from "./mirror-disk.ts";
import { lockKeys } from "./operation-queue.ts";
import {
  blockError,
  exportedText,
  MiB,
  MIN_POOL_BYTES,
  spaceText,
  stepFailure,
  toPoolAddition,
  toPoolAdditionError,
  wakePower,
} from "./pool-addition-support.ts";
import type { PoolSide } from "./pool-side.ts";
import type { UsbDevice } from "./recognition.ts";
import { performExport } from "./sleep.ts";
import { DiskError, PoolAdditionError, type PoolAdditionFlows } from "./types.ts";

export interface PoolAdditionDeps {
  readonly core: DevicesCore;
  readonly pools: Pick<PoolSide, "exportNow">;
  /** The Add ended, or a read powered the Disk on: the Disk sleeps as its setting says. */
  readonly sleepIdleDisks: (diskIds: readonly string[]) => void;
}

type SpacesRead = HelperResult<"disk.readPoolSpaces">;

/** The Disk's spaces as read after waking its power; `poweredOn` when this read bound the Disk. */
interface Read {
  readonly device: UsbDevice;
  readonly read: SpacesRead;
  readonly poweredOn: boolean;
}

/** An Add that passed its checks: what it takes and what it exports. */
interface Plan {
  readonly disk: DiskRow;
  readonly busId: string;
  readonly space: PoolAdditionSpace;
  readonly name: string;
  readonly confirmation: ConfirmationArgument | undefined;
  /** A destroyed pool's Partition: the pool its label names. */
  readonly oldPool: DestroyedPool | null;
  /** A Partition's unique id, as read before the Add. */
  readonly partitionUuid: string | null;
  readonly exporting: readonly PoolAdditionExportedPool[];
}

/** What the running Add did so far, for its end and its `pool-add` entry. */
interface Progress {
  /** A host command ran: the Add leaves a `pool-add` entry. */
  ranCommand: boolean;
  partition: number | null;
}

/**
 * Add a pool (platform 0017): a new Single Pool on an added Disk's free space, empty Partition, or Partition left by a
 * destroyed pool. Each Add holds the Disk's queue and those of its Pools from its checks to its end, and is stored as a
 * pool addition before each next step, so a restart imports the Pools it exported again (`resume`).
 */
export class PoolAdditions implements PoolAdditionFlows {
  readonly #deps: PoolAdditionDeps;
  /** The additions this process is running or resuming now, which `resume` leaves alone. */
  readonly #active = new Set<string>();

  constructor(deps: PoolAdditionDeps) {
    this.#deps = deps;
  }

  async space(diskId: string): Promise<PoolSpaceView> {
    const { core, sleepIdleDisks } = this.#deps;
    const disk = this.#disk(diskId);
    const pools = poolsOfDisk(core.db, diskId);
    // On the Disk's queue, so the read never powers on a Disk a sleep is powering down.
    const read = await core.queue.runHolding(
      lockKeys(
        pools.map((pool) => pool.id),
        [diskId],
      ),
      async () => {
        const spaces = await this.#read(disk);
        if (spaces === null) return { spaces, takenPoolNames: [] };
        try {
          return { spaces, takenPoolNames: await this.#takenPoolNames() };
        } catch (error) {
          throw toPoolAdditionError(error);
        }
      },
    );
    // A Disk this read powered on sleeps again as its setting says: the Add wakes it again when it starts.
    if (read.spaces?.poweredOn === true) sleepIdleDisks([diskId]);
    const base = { diskId, diskLabel: disk.label, pools: pools.map((pool) => ({ id: pool.id, name: pool.name })) };
    if (read.spaces === null) return { ...base, busId: null, sizeBytes: null, blocked: "not-found", spaces: [], takenPoolNames: [] };
    const { device, read: spaces } = read.spaces;
    const owners = new Map(poolsOnLayout(core, disk, spaces.layout).partitions.map((partition) => [partition.number, partition.poolId]));
    return {
      ...base,
      busId: device.busId,
      sizeBytes: spaces.layout.sizeBytes,
      blocked: spaceBlockOf(spaces) ?? this.#useBlock(diskId),
      spaces: spaces.spaces.map((space) =>
        space.kind === "refused-partition" ? { ...space, poolId: owners.get(space.number) ?? null } : space,
      ),
      takenPoolNames: read.takenPoolNames,
    };
  }

  async start(diskId: string, body: StartPoolAdditionBody): Promise<PoolAddition> {
    const { core } = this.#deps;
    this.#disk(diskId);
    // Checked before the queue too, so a refused Add never wakes the Disk; again at its turn.
    const block = this.#useBlock(diskId);
    if (block !== null) throw blockError(block);
    const poolIds = poolsOfDisk(core.db, diskId).map((pool) => pool.id);
    return await new Promise((resolve, reject) => {
      void core.queue
        .runHolding(lockKeys(poolIds, [diskId]), async () => {
          let plan: Plan;
          try {
            plan = await this.#check(diskId, body);
          } catch (error) {
            reject(error instanceof Refused ? error.cause : toPoolAdditionError(error));
            // A Disk the refused Add powered on sleeps again as its setting says.
            if (error instanceof Refused && error.poweredOn) this.#deps.sleepIdleDisks([diskId]);
            return;
          }
          const row = insertPoolAddition(
            core.db,
            { id: randomUUID(), diskId, space: plan.space, poolName: plan.name, exportedPools: plan.exporting },
            core.now(),
          );
          this.#active.add(row.id);
          resolve(toPoolAddition(row, plan.disk));
          try {
            await this.#run(plan, row.id);
          } finally {
            // An Add whose end failed is left unfinished: the next `resume` ends it.
            this.#active.delete(row.id);
          }
        })
        .catch(reject);
    });
  }

  get(additionId: string): PoolAddition | null {
    const { db } = this.#deps.core;
    const row = getPoolAddition(db, additionId);
    return row === undefined ? null : toPoolAddition(row, getDisk(db, row.diskId));
  }

  /**
   * On each pass that reaches the helper, so at start, when the helper connects again, and after a re-import the
   * helper didn't answer: each addition neither `done` nor `failed` that this process isn't running imports the Pools
   * it exported again, on its Disk's queue, and ends `done` when its Pool is stored, else `failed` (`interrupted`).
   */
  async resume(): Promise<void> {
    const { core } = this.#deps;
    const stale = listUnfinishedPoolAdditions(core.db).filter((row) => !this.#active.has(row.id));
    for (const row of stale) this.#active.add(row.id);
    await Promise.all(
      stale.map(async ({ id, diskId }) => {
        const poolIds = poolsOfDisk(core.db, diskId).map((pool) => pool.id);
        try {
          await core.queue.runHolding(lockKeys(poolIds, [diskId]), async () => {
            const row = getPoolAddition(core.db, id);
            if (row === undefined || row.step === "done" || row.step === "failed") return;
            const interrupted =
              row.poolId === null && row.errorCode === null
                ? new PoolAdditionError("interrupted", "NotLost restarted before the pool was made.")
                : null;
            await this.#end(row.id, interrupted ?? (row.errorCode === null ? null : undefined));
          });
        } finally {
          this.#active.delete(id);
        }
      }),
    );
  }

  /**
   * The Add's checks, in the order the contract gives them, then the name and the space. A refusal after the read is
   * thrown as `Refused`, saying whether the read powered the Disk on.
   */
  async #check(diskId: string, body: StartPoolAdditionBody): Promise<Plan> {
    const { core } = this.#deps;
    const disk = this.#disk(diskId);
    const spaces = await this.#read(disk);
    if (spaces === null) throw blockError("not-found");
    const { device, read, poweredOn } = spaces;
    try {
      const block = spaceBlockOf(read) ?? this.#useBlock(diskId);
      if (block !== null) throw blockError(block);
      const { helper } = core.env;
      const [imported, importable] = await Promise.all([helper.call("pool.listImported", {}), helper.call("pool.listImportable", {})]);
      if ([...imported.pools, ...importable.pools].some((pool) => pool.name === body.name)) {
        throw new PoolAdditionError("name-taken", `A pool named ${body.name} is already on this host.`);
      }
      const oldPool = checkSpace(body, read.spaces);
      const exporting = poolsOfDisk(core.db, diskId).flatMap((pool) =>
        imported.pools.some((listed) => listed.guid === pool.guid)
          ? [{ guid: pool.guid, poolId: pool.id, name: pool.name, reimported: null, message: null }]
          : [],
      );
      const { space } = body;
      const partitionUuid =
        space.kind === "free-space" ? null : (read.layout.partitions.find((partition) => partition.number === space.number)?.uuid ?? null);
      return { disk, busId: device.busId, space, name: body.name, confirmation: body.confirmation, oldPool, partitionUuid, exporting };
    } catch (error) {
      throw new Refused(toPoolAdditionError(error), poweredOn);
    }
  }

  /** Names a new Pool can't take: the pools imported or importable on the host, as Prepare has them. */
  async #takenPoolNames(): Promise<string[]> {
    const { helper } = this.#deps.core.env;
    const [imported, importable] = await Promise.all([helper.call("pool.listImported", {}), helper.call("pool.listImportable", {})]);
    return [...new Set([...imported.pools, ...importable.pools].map((pool) => pool.name))].toSorted();
  }

  /** Wakes the Disk's power and reads its spaces; null when it isn't plugged in. */
  async #read(disk: DiskRow): Promise<Read | null> {
    const { core } = this.#deps;
    try {
      const woken = await wakePower(core, disk);
      if (woken === null) return null;
      const read = await core.env.helper.call("disk.readPoolSpaces", { busId: woken.device.busId });
      return { ...woken, read };
    } catch (error) {
      throw toPoolAdditionError(error);
    } finally {
      await core.presence.refresh().catch(() => undefined);
      core.emitDisk(disk.id);
    }
  }

  /** Why the Disk's Pools can't be exported now, as Export is refused, or another flow holds the Disk. */
  #useBlock(diskId: string): PoolAdditionBlock | null {
    const { leases, scans, presence, db } = this.#deps.core;
    const pools = poolsOfDisk(db, diskId);
    if (pools.some((pool) => leases.holders(pool.id, "run").length > 0)) return "run-active";
    if (pools.some((pool) => leases.holders(pool.id, "browse").length > 0)) return "browsing";
    if (pools.some((pool) => scans.get(pool.id)?.kind === "scrub")) return "scrub-running";
    if (pools.some((pool) => scans.get(pool.id)?.kind === "resilver")) return "resilvering";
    if (pools.some((pool) => isPoolReadOnly(pool, presence.snapshot))) return "read-only";
    if (pools.some((pool) => leases.holders(pool.id, "hand").includes(MIRROR_DISK_HOLDER))) return "busy";
    if (listUnfinishedPoolAdditions(db, diskId).length > 0) return "busy";
    return null;
  }

  /** The Add's steps, each stored before the next; the exported Pools are imported again whatever happens. */
  async #run(plan: Plan, id: string): Promise<void> {
    const progress: Progress = { ranCommand: false, partition: null };
    let failure: PoolAdditionError | null = null;
    try {
      await this.#export(plan, id, progress);
      const partition = await this.#makeSpace(plan, id, progress);
      await this.#create(plan, id, partition, progress);
    } catch (error) {
      failure = stepFailure(error, "create-failed");
    }
    await this.#end(id, failure, { plan, progress });
  }

  /** Exports each Pool as Export does: a failure is saved on the Pool, which stays imported. */
  async #export(plan: Plan, id: string, progress: Progress): Promise<void> {
    const { core, pools } = this.#deps;
    for (const exporting of plan.exporting) {
      const pool = exporting.poolId === null ? undefined : getPool(core.db, exporting.poolId);
      try {
        await (pool === undefined
          ? performExport({ ...core.env, step: hideStep }, exporting.guid)
          : pools.exportNow(pool, [plan.disk.id], hideStep));
      } catch (error) {
        // An unmount or the export ran on the host and failed; only a helper that can't be reached ran nothing.
        const failure = stepFailure(error, "export-failed");
        if (failure.code === "export-failed") progress.ranCommand = true;
        throw failure;
      }
      progress.ranCommand = true;
    }
    this.#update(id, { step: "exported" });
  }

  /** Free space gets a new Partition, a destroyed pool's Partition its label cleared; answers the Partition's number. */
  async #makeSpace(plan: Plan, id: string, progress: Progress): Promise<number> {
    const { helper, mutate } = this.#deps.core.env;
    const { space, busId } = plan;
    if (space.kind === "empty-partition") return space.number;
    if (space.kind === "free-space") {
      let answer;
      try {
        answer = await mutate(() => helper.call("disk.addPartition", { busId, startBytes: space.startBytes, sizeBytes: space.sizeBytes }));
      } catch (error) {
        if (commandRan(error)) progress.ranCommand = true;
        throw stepFailure(error, "partition-failed");
      }
      progress.ranCommand = true;
      progress.partition = answer.partition.number;
      this.#update(id, { step: "partition-written" });
      return answer.partition.number;
    }
    const confirmation = plan.confirmation;
    let answer;
    try {
      answer = await mutate(() =>
        helper.call("partition.clearDestroyedPool", {
          busId,
          partition: space.number,
          ...(confirmation === undefined ? {} : { confirmation }),
        }),
      );
    } catch (error) {
      if (commandRan(error)) {
        progress.ranCommand = true;
        this.#auditClear(plan, space.number, { ok: false, message: error.message });
      }
      throw stepFailure(error, "clear-failed");
    }
    progress.ranCommand = true;
    if (!answer.ok) {
      const message = answer.message ?? "The partition's label could not be cleared.";
      this.#auditClear(plan, space.number, { ok: false, message });
      throw new PoolAdditionError("clear-failed", message);
    }
    this.#auditClear(plan, space.number, { ok: true });
    this.#update(id, { step: "label-cleared" });
    return space.number;
  }

  /** `pool.create` on the Partition, then the Pool and its member stored at once, linked to the Disk. */
  async #create(plan: Plan, id: string, partition: number, progress: Progress): Promise<void> {
    const { core } = this.#deps;
    let answer;
    try {
      answer = await core.env.mutate(() =>
        core.env.helper.call("pool.create", { name: plan.name, device: { busId: plan.busId, partition }, storedDisk: true }),
      );
    } catch (error) {
      if (commandRan(error)) progress.ranCommand = true;
      throw stepFailure(error, "create-failed");
    }
    progress.ranCommand = true;
    const member = answer.pool.members.find((candidate) => candidate.partitionNumber === partition) ?? answer.pool.members[0];
    const poolId = randomUUID();
    const now = core.now();
    core.db.transaction((tx) => {
      insertPool(
        tx,
        { id: poolId, name: answer.pool.name, guid: answer.pool.guid, layout: "single" },
        [
          {
            diskId: plan.disk.id,
            vdevGuid: member?.vdevGuid ?? null,
            partitionUuid: member?.partitionUuid ?? null,
            partitionNumber: member?.partitionNumber ?? partition,
            wholeDisk: false,
          },
        ],
        now,
      );
      updatePoolAddition(tx, id, { step: "pool-created", poolId }, now);
    });
    core.emitDisk(plan.disk.id);
  }

  /**
   * Imports the exported Pools again by GUID, then ends the addition: `done`, or `failed` with the failure. A failure
   * of `undefined` keeps the error stored. A helper that can't be reached leaves it at `reimporting`, for `resume`.
   */
  async #end(
    id: string,
    failure: PoolAdditionError | null | undefined,
    ran?: { readonly plan: Plan; readonly progress: Progress },
  ): Promise<void> {
    const { core, sleepIdleDisks } = this.#deps;
    const error = failure === null || failure === undefined ? {} : { error: { code: failure.code, message: failure.message } };
    this.#update(id, { step: "reimporting", ...error });
    const pending = await this.#reimport(id);
    const row = getPoolAddition(core.db, id);
    if (row === undefined) return;
    if (!pending) {
      const failed = row.errorCode !== null || row.poolId === null;
      this.#update(id, { step: failed ? "failed" : "done" });
      if (ran === undefined || ran.progress.ranCommand) this.#auditAdd(id, ran?.progress.partition ?? null);
    }
    await core.presence.refresh().catch(() => undefined);
    core.emitDisk(row.diskId);
    if (!pending) sleepIdleDisks([row.diskId]);
  }

  /**
   * Imports each exported Pool again that isn't yet. One that fails keeps the `failed` problem with the host's message,
   * so it shows as not imported. Answers true when the helper couldn't be reached, so some are still to import.
   */
  async #reimport(id: string): Promise<boolean> {
    const { core } = this.#deps;
    const row = getPoolAddition(core.db, id);
    if (row === undefined) return false;
    const { helper, mutate } = core.env;
    let imported: Set<string>;
    try {
      imported = new Set((await helper.call("pool.listImported", {})).pools.map((pool) => pool.guid));
    } catch {
      // Without the list, a Pool that was never exported would be imported again and fail: `resume` tries again.
      return true;
    }
    let pending = false;
    const pools: PoolAdditionExportedPool[] = [];
    for (const pool of row.exportedPools) {
      if (pool.reimported === true || pending) {
        pools.push(pool);
        continue;
      }
      if (imported.has(pool.guid)) {
        pools.push({ ...pool, reimported: true, message: null });
        continue;
      }
      try {
        await mutate(() => helper.call("pool.import", { guid: pool.guid }));
        pools.push({ ...pool, reimported: true, message: null });
      } catch (error) {
        if (error instanceof HelperUnavailable) {
          pending = true;
          pools.push(pool);
          continue;
        }
        const message = error instanceof Error ? error.message : String(error);
        pools.push({ ...pool, reimported: false, message });
        // On the Pool, so it shows as not imported with its problem, and on its Disk, whose own problem is cleared.
        if (pool.poolId !== null) {
          core.recordFailure(new DiskError("failed", `The pool could not be imported again: ${message}`), {
            poolId: pool.poolId,
            diskIds: [row.diskId],
            onPool: true,
          });
        }
      }
    }
    this.#update(id, { exportedPools: pools });
    return pending;
  }

  /** The `partition-clear` entry (platform 0017): the Partition, the old pool and the confirmation, never its typed text. */
  #auditClear(plan: Plan, number: number, outcome: { readonly ok: true } | { readonly ok: false; readonly message: string }): void {
    const { core } = this.#deps;
    const old = plan.oldPool === null ? "a destroyed pool" : `destroyed pool ${plan.oldPool.name} (GUID ${plan.oldPool.guid})`;
    const uuid = plan.partitionUuid === null ? "" : ` (unique id ${plan.partitionUuid})`;
    const what = `the label of ${old} on Partition ${String(number)}${uuid} of disk ${plan.disk.label}`;
    const confirmed = plan.confirmation === undefined ? "" : ` Confirmation ${plan.confirmation.id}.`;
    core.audit.record({
      action: "partition-clear",
      disk: { id: plan.disk.id, name: plan.disk.label },
      result: outcome.ok ? "succeeded" : "failed",
      detail: outcome.ok ? `Cleared ${what}.${confirmed}` : `Clearing ${what} failed: ${outcome.message}${confirmed}`,
    });
  }

  /** The `pool-add` entry at the Add's end: the Disk, the new Pool, the space, the exported Pools and any failure. */
  #auditAdd(id: string, partition: number | null): void {
    const { core } = this.#deps;
    const row = getPoolAddition(core.db, id);
    if (row === undefined) return;
    const disk = getDisk(core.db, row.diskId);
    const label = disk?.label ?? "the disk";
    const pool = row.poolId === null ? undefined : getPool(core.db, row.poolId);
    const where = `on disk ${label} in ${spaceText(row.space, partition)}`;
    const exported = exportedText(row.exportedPools);
    const ok = row.step === "done";
    const made = pool === undefined ? `pool ${row.poolName}` : `pool ${pool.name} (GUID ${pool.guid})`;
    core.audit.record({
      action: "pool-add",
      ...(disk === undefined ? {} : { disk: { id: disk.id, name: disk.label } }),
      ...(pool === undefined ? {} : { pool: { id: pool.id, name: pool.name } }),
      result: ok ? "succeeded" : "failed",
      detail: ok
        ? `Added ${made} ${where}. ${exported}`
        : `Adding ${made} ${where} failed: ${row.errorMessage ?? "an import failed."} ${exported}`,
    });
  }

  #update(id: string, change: PoolAdditionChange): void {
    const { core } = this.#deps;
    updatePoolAddition(core.db, id, change, core.now());
  }

  #disk(diskId: string): DiskRow {
    const disk = getDisk(this.#deps.core.db, diskId);
    if (disk === undefined) throw new PoolAdditionError("not-found", "There is no such disk.");
    return disk;
  }
}

/**
 * The space asked for, against the spaces the helper read now: a free space's start and a size of whole MiB, at least
 * 64 MiB, that fits; or an empty or destroyed pool's Partition by number, the latter with its confirmation. Answers
 * the destroyed pool, for a destroyed pool's Partition.
 */
function checkSpace(body: StartPoolAdditionBody, spaces: readonly HostPoolSpace[]): DestroyedPool | null {
  const { space } = body;
  if (space.kind === "free-space") {
    const free = spaces.find((candidate) => candidate.kind === "free-space" && candidate.startBytes === space.startBytes);
    if (free === undefined) throw new PoolAdditionError("space-not-free", "Nothing is free there on the disk any more.");
    if (space.sizeBytes === "rest") return null;
    if (space.sizeBytes % MiB !== 0 || space.sizeBytes < MIN_POOL_BYTES) {
      throw new PoolAdditionError("space-too-small", "A new pool takes whole MiB, at least 64 MiB.");
    }
    if (space.sizeBytes > free.sizeBytes) throw new PoolAdditionError("space-not-free", "The pool doesn't fit the free space.");
    return null;
  }
  const partition = spaces.find((candidate) => candidate.kind === space.kind && "number" in candidate && candidate.number === space.number);
  if (partition === undefined) {
    throw new PoolAdditionError("partition-not-free", `Partition ${String(space.number)} can't take a new pool now.`);
  }
  if (partition.kind !== "destroyed-pool") return null;
  if (body.confirmation === undefined) {
    throw new PoolAdditionError("confirmation-required", `Type ${partition.oldPool.name} to clear the old pool's label first.`);
  }
  return partition.oldPool;
}

/** The export's steps aren't shown: the Add shows its own progress. */
const hideStep = (): void => undefined;

/** A refusal of `#check` once the Disk was read, saying whether the read powered it on. */
class Refused extends Error {
  override readonly cause: unknown;
  readonly poweredOn: boolean;

  constructor(cause: unknown, poweredOn: boolean) {
    super("The Add was refused.");
    this.cause = cause;
    this.poweredOn = poweredOn;
  }
}
