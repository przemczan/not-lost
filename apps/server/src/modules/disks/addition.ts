import { randomUUID } from "node:crypto";
import type { AdditionRefusalCode, AdditionStep, DiskAddition, FoundPool, HelperResult, HostPoolMember } from "@notlost/contracts";
import {
  addDisk,
  getDisk,
  getPoolByGuid,
  listDisks,
  listPoolMembers,
  poolDiskLabels,
  type Db,
  type NewDiskWithPools,
  type PoolMemberLink,
} from "@notlost/core";
import { toDiskError } from "./errors.ts";
import { checkLabel } from "./labels.ts";
import { incompleteMessage } from "./mirror-problems.ts";
import type { OperationQueue } from "./operation-queue.ts";
import type { OperationEnv } from "./operations.ts";
import { findDisk, isAddedDisk, memberOnDevice, type UsbDevice } from "./recognition.ts";
import { DiskError, type AdditionRequest } from "./types.ts";

export interface AdditionDeps extends Pick<OperationEnv, "helper" | "clock" | "timings" | "delay" | "mutate"> {
  readonly db: Db;
  readonly queue: OperationQueue;
  /** A disk row was saved. */
  readonly onDiskAdded: (diskId: string) => void;
}

/** A pool as the host lists it, importable or imported. */
type ListedPool = HelperResult<"pool.listImportable">["pools"][number] | HelperResult<"pool.listImported">["pools"][number];

/** What a `found` addition keeps until the user confirms it: the disk as it was read, the USB disks beside it, and its pools. */
interface FoundDisk {
  readonly device: UsbDevice;
  readonly devices: readonly UsbDevice[];
  readonly pools: readonly ListedPool[];
}

/**
 * How a pool on the disk is saved (devices 0006): a new Pool, or the member of a stored Mirror that waits on no Disk.
 * A new Mirror's other side is on an added Disk, or on none (`pool-incomplete`).
 */
interface PoolPlan {
  readonly listed: ListedPool;
  /** The member on this disk; undefined when its label couldn't be read. */
  readonly own: HostPoolMember | undefined;
  /** The stored Mirror this disk's member is the missing side of. */
  readonly link: { readonly poolId: string; readonly vdevGuid: string } | null;
  /** A new Mirror's other side: its vdev GUID, its facts when present, and its added Disk. */
  readonly other: { readonly vdevGuid: string; readonly member: HostPoolMember | undefined; readonly diskId: string | null } | null;
  /** The label of the added Disk the Mirror's other side is on. */
  readonly mirroredWith: string | null;
}

class Refused extends Error {
  readonly code: AdditionRefusalCode;

  constructor(code: AdditionRefusalCode, message: string) {
    super(message);
    this.code = code;
  }
}

const usbKey = (busId: string): string => `usb:${busId}`;

/**
 * Add disk (devices 0001, 0006): bind the disk if needed, wait until a pool lists it, read every pool on it and list
 * them (`found`), then put the disk back in the power state it was found in. Nothing is saved until the user confirms:
 * then the Disk is saved with every Pool and its member on it, and linked to each stored Mirror waiting for it, in one
 * transaction (`added`). The additions live in
 * memory, by id.
 */
export class Additions {
  readonly #deps: AdditionDeps;
  readonly #additions = new Map<string, DiskAddition>();
  readonly #found = new Map<string, FoundDisk>();
  readonly #listeners = new Set<(addition: DiskAddition) => void>();

  constructor(deps: AdditionDeps) {
    this.#deps = deps;
  }

  get(additionId: string): DiskAddition | null {
    return this.#additions.get(additionId) ?? null;
  }

  onChange(listener: (addition: DiskAddition) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Checks the request, then reads the disk in the background. */
  async start(request: AdditionRequest): Promise<string> {
    const { db, helper } = this.#deps;
    const label = checkLabel(db, request.label);
    const { devices } = await helper.call("usb.list", {}).catch((error: unknown) => {
      throw toDiskError(error);
    });
    const device = devices.find((candidate) => candidate.busId === request.busId);
    if (device === undefined) throw new DiskError("not-listed", "The host does not list this USB disk.");
    if (listDisks(db).some((disk) => isAddedDisk(disk, device))) throw new DiskError("already-added", "This disk is already added.");

    const additionId = randomUUID();
    this.#set({
      additionId,
      busId: request.busId,
      label,
      status: "running",
      step: null,
      diskId: null,
      pools: [],
      refusal: null,
    });
    void this.#deps.queue.run(usbKey(request.busId), () => this.#read(additionId, request));
    return additionId;
  }

  /**
   * Adds the Disk with every Pool a `found` addition lists. Throws `DiskError("unknown-addition")`, or
   * `DiskError("not-applicable")` unless the addition is `found`; resolves once it is `added` or `refused`.
   */
  confirm(additionId: string): Promise<void> {
    const addition = this.#additions.get(additionId);
    if (addition === undefined) throw new DiskError("unknown-addition", "There is no such disk addition.");
    const found = this.#found.get(additionId);
    if (addition.status !== "found" || found === undefined) {
      throw new DiskError("not-applicable", "This disk addition has no pools waiting to be added.");
    }
    this.#found.delete(additionId);
    this.#update(additionId, { status: "running" });
    return this.#deps.queue.run(usbKey(addition.busId), () => {
      this.#finish(additionId, () => this.#save(addition, found));
      return Promise.resolve();
    });
  }

  async #read(additionId: string, request: AdditionRequest): Promise<void> {
    const { helper, mutate } = this.#deps;
    const { busId } = request;
    let boundByUs = false;
    let found: FoundDisk | undefined;
    let plans: PoolPlan[] = [];
    let failure: unknown;
    try {
      const device = await this.#device(busId);
      if (!device.bound) {
        this.#step(additionId, "powering-on");
        await mutate(() => helper.call("usb.bind", { busId }));
        boundByUs = true;
      }
      this.#step(additionId, "waiting-for-pool");
      found = await this.#waitForPools(busId);
      this.#step(additionId, "finding-pool");
      plans = this.#check(found, request.expectedPoolName);
    } catch (error) {
      failure = error;
    }
    // A disk the addition woke goes back to sleep, whatever came of it. A failure here leaves the disk bound.
    if (boundByUs) await mutate(() => helper.call("usb.unbind", { busId })).catch(() => undefined);
    if (found === undefined || failure !== undefined) {
      this.#refuse(additionId, failure);
      return;
    }
    const addition = this.#additions.get(additionId);
    if (addition === undefined) return;
    if (request.confirm === true) {
      const disk = found;
      this.#finish(additionId, () => this.#save(addition, disk));
      return;
    }
    this.#found.set(additionId, found);
    this.#update(additionId, { status: "found", step: null, pools: plans.map(foundPool) });
  }

  async #device(busId: string): Promise<UsbDevice> {
    return (await this.#devices(busId)).device;
  }

  async #devices(busId: string): Promise<{ device: UsbDevice; devices: readonly UsbDevice[] }> {
    const { devices } = await this.#deps.helper.call("usb.list", {});
    const device = devices.find((candidate) => candidate.busId === busId);
    if (device === undefined) throw new Refused("not-listed", "The USB disk is gone.");
    return { device, devices };
  }

  /** Polls until a pool lists a block device of the disk, then takes every such pool, importable or already imported. */
  async #waitForPools(busId: string): Promise<FoundDisk> {
    const { helper, clock, timings, delay } = this.#deps;
    const startedAt = clock().getTime();
    for (;;) {
      const { device, devices } = await this.#devices(busId);
      const [importable, imported] = await Promise.all([helper.call("pool.listImportable", {}), helper.call("pool.listImported", {})]);
      const pools = [...importable.pools, ...imported.pools]
        .filter((pool) => pool.devices.some((name) => device.blockDevices.includes(name)))
        .toSorted((a, b) => a.name.localeCompare(b.name));
      if (pools.length > 0) return { device, devices, pools };
      const waited = clock().getTime() - startedAt;
      if (waited >= timings.wakeLimitMs) throw new Refused("no-pool", "No ZFS pool was found on this disk.");
      await delay(Math.min(timings.wakePollMs, timings.wakeLimitMs - waited));
    }
  }

  /**
   * Refuses the disk unless the expected pool is on it and each pool is a Single or two-way Mirror Pool NotLost doesn't
   * know yet, or a stored Mirror's side that waits on no Disk.
   */
  #check(found: FoundDisk, expectedPoolName: string | undefined): PoolPlan[] {
    const { pools } = found;
    if (expectedPoolName !== undefined && !pools.some((pool) => pool.name === expectedPoolName)) {
      const names = pools.map((pool) => pool.name).join(", ");
      throw new Refused("pool-mismatch", `The pools on this disk are ${names}, not ${expectedPoolName}.`);
    }
    for (const pool of pools) {
      // The host lists two sides on one disk, a wider mirror and any other layout as `other` (devices 0006).
      if (pool.layout === "other") {
        throw new Refused(
          "unsupported-layout",
          `Pool ${pool.name} is not on one disk alone or mirrored on two disks. NotLost does not manage this layout.`,
        );
      }
    }
    return this.#plan(found);
  }

  /** How each pool is saved, as the database stands now; refuses a pool already added. */
  #plan({ device, devices, pools }: FoundDisk): PoolPlan[] {
    return pools.map((listed) => {
      const own = memberOnDevice(listed.members, device);
      const known = getPoolByGuid(this.#deps.db, listed.guid);
      if (known !== undefined) return this.#planLink(listed, own, known.id);
      if (listed.layout !== "mirror") return { listed, own, link: null, other: null, mirroredWith: null };
      return this.#planMirror(listed, own, devices);
    });
  }

  /** A stored Pool's GUID is fine only for a Mirror whose member on this disk waits on no Disk; else `pool-already-added`. */
  #planLink(listed: ListedPool, own: HostPoolMember | undefined, poolId: string): PoolPlan {
    const { db } = this.#deps;
    const stored = listPoolMembers(db, poolId);
    const waiting = stored.find((member) => member.diskId === null && own !== undefined && member.vdevGuid === own.vdevGuid);
    if (waiting === undefined || own === undefined) {
      const labels = poolDiskLabels(db, poolId);
      const where = labels === "" ? "" : ` on ${labels}`;
      throw new Refused("pool-already-added", `Pool ${listed.name} is already added${where}.`);
    }
    const otherDiskId = stored.find((member) => member !== waiting)?.diskId ?? null;
    const mirroredWith = otherDiskId === null ? null : (getDisk(db, otherDiskId)?.label ?? null);
    return { listed, own, link: { poolId, vdevGuid: own.vdevGuid }, other: null, mirroredWith };
  }

  /** A new Mirror: its other side, known by its vdev GUID, on the added Disk that holds it or on none. */
  #planMirror(listed: ListedPool, own: HostPoolMember | undefined, devices: readonly UsbDevice[]): PoolPlan {
    const otherMember = listed.members.find((member) => member.vdevGuid !== own?.vdevGuid);
    const otherGuid = otherMember?.vdevGuid ?? listed.absentMembers[0];
    if (own === undefined || otherGuid === undefined) {
      throw new Refused("failed", `NotLost could not read which side of mirror pool ${listed.name} is on this disk.`);
    }
    const otherDisk =
      otherMember === undefined
        ? undefined
        : listDisks(this.#deps.db).find((disk) => {
            const found = findDisk(disk, devices);
            return found.kind === "found" && found.device.blockDevices.includes(otherMember.disk);
          });
    return {
      listed,
      own,
      link: null,
      other: { vdevGuid: otherGuid, member: otherMember, diskId: otherDisk?.id ?? null },
      mirroredWith: otherDisk?.label ?? null,
    };
  }

  /**
   * Saves the Disk with every Pool, each with its member on the disk and a Mirror's other side, and links each stored
   * Mirror's side it holds, after checking again that neither is known.
   */
  #save(addition: DiskAddition, found: FoundDisk): string {
    const { db, clock } = this.#deps;
    const { device } = found;
    if (listDisks(db).some((disk) => isAddedDisk(disk, device))) throw new Refused("already-added", "This disk is already added.");
    const plans = this.#plan(found);
    const diskId = randomUUID();
    const now = clock().toISOString();
    const pools: NewDiskWithPools["pools"][number][] = [];
    const links: PoolMemberLink[] = [];
    for (const plan of plans) {
      const { listed, own, link, other } = plan;
      if (link !== null) {
        links.push({ ...link, device: deviceFacts(own) });
        continue;
      }
      const incomplete = other !== null && other.diskId === null;
      pools.push({
        pool: { id: randomUUID(), name: listed.name, guid: listed.guid, layout: other === null ? "single" : "mirror" },
        members: [
          { diskId, vdevGuid: own?.vdevGuid ?? null, ...deviceFacts(own) },
          ...(other === null ? [] : [{ diskId: other.diskId, vdevGuid: other.vdevGuid, ...deviceFacts(other.member) }]),
        ],
        ...(incomplete ? { problem: { code: "pool-incomplete", message: incompleteMessage(listed.name), at: now } } : {}),
      });
    }
    addDisk(
      db,
      {
        disk: {
          id: diskId,
          label: checkLabel(db, addition.label),
          usbVendor: device.vendor,
          usbProduct: device.product,
          usbSerial: device.serial,
          usbPort: addition.busId,
          usbModel: device.model,
          sizeBytes: device.sizeBytes,
        },
        pools,
        links,
      },
      now,
    );
    return diskId;
  }

  /** Runs the save and records what came of it: `added`, or `refused`. */
  #finish(additionId: string, save: () => string): void {
    let diskId: string;
    try {
      diskId = save();
    } catch (error) {
      this.#refuse(additionId, error);
      return;
    }
    this.#update(additionId, { status: "added", step: null, diskId });
    this.#deps.onDiskAdded(diskId);
  }

  #refuse(additionId: string, error: unknown): void {
    const refusal = error instanceof Refused ? { code: error.code, message: error.message } : refusalOf(toDiskError(error));
    this.#update(additionId, { status: "refused", step: null, refusal });
  }

  #step(additionId: string, step: AdditionStep): void {
    this.#update(additionId, { step });
  }

  #update(additionId: string, changes: Partial<DiskAddition>): void {
    const current = this.#additions.get(additionId);
    if (current !== undefined) this.#set({ ...current, ...changes });
  }

  #set(addition: DiskAddition): void {
    this.#additions.set(addition.additionId, addition);
    for (const listener of this.#listeners) listener(addition);
  }
}

/** A member's device facts; unknown (null) when its label couldn't be read. */
function deviceFacts(member: HostPoolMember | undefined): {
  partitionUuid: string | null;
  partitionNumber: number | null;
  wholeDisk: boolean | null;
} {
  return {
    partitionUuid: member?.partitionUuid ?? null,
    partitionNumber: member?.partitionNumber ?? null,
    wholeDisk: member?.wholeDisk ?? null,
  };
}

/** A pool as the user sees it before confirming: its name, layout, the Whole disk or Partition it uses here, and a Mirror's other disk. */
function foundPool({ listed, own, link, other, mirroredWith }: PoolPlan): FoundPool {
  return {
    name: listed.name,
    guid: listed.guid,
    layout: link !== null || other !== null ? "mirror" : "single",
    wholeDisk: own?.wholeDisk ?? null,
    partitionUuid: own?.partitionUuid ?? null,
    partitionNumber: own?.partitionNumber ?? null,
    mirroredWith,
    otherDiskNotAdded: other !== null && other.diskId === null,
  };
}

function refusalOf(error: DiskError): { code: AdditionRefusalCode; message: string } {
  switch (error.code) {
    case "helper-unavailable":
    case "already-added":
    case "not-listed":
    case "unsupported-layout":
      return { code: error.code, message: error.message };
    default:
      return { code: "failed", message: error.message };
  }
}
