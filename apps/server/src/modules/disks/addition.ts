import { randomUUID } from "node:crypto";
import type { AdditionRefusalCode, AdditionStep, DiskAddition, FoundPool, HelperResult } from "@notlost/contracts";
import { addDisk, getPoolByGuid, listDisks, poolDiskLabels, type Db } from "@notlost/core";
import { toDiskError } from "./errors.ts";
import { checkLabel } from "./labels.ts";
import type { OperationQueue } from "./operation-queue.ts";
import type { OperationEnv } from "./operations.ts";
import { isAddedDisk, memberOnDevice, type UsbDevice } from "./recognition.ts";
import { DiskError, type AdditionRequest } from "./types.ts";

export interface AdditionDeps extends Pick<OperationEnv, "helper" | "clock" | "timings" | "delay" | "mutate"> {
  readonly db: Db;
  readonly queue: OperationQueue;
  /** A disk row was saved. */
  readonly onDiskAdded: (diskId: string) => void;
}

/** A pool as the host lists it, importable or imported. */
type ListedPool = HelperResult<"pool.listImportable">["pools"][number] | HelperResult<"pool.listImported">["pools"][number];

/** What a `found` addition keeps until the user confirms it: the disk as it was read, and its pools. */
interface FoundDisk {
  readonly device: UsbDevice;
  readonly pools: readonly ListedPool[];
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
 * then the Disk is saved with every Pool and its member on it, in one transaction (`added`). The additions live in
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
      this.#check(found.pools, request.expectedPoolName);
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
    this.#update(additionId, { status: "found", step: null, pools: found.pools.map((pool) => foundPool(pool, found.device)) });
  }

  async #device(busId: string): Promise<UsbDevice> {
    const { devices } = await this.#deps.helper.call("usb.list", {});
    const device = devices.find((candidate) => candidate.busId === busId);
    if (device === undefined) throw new Refused("not-listed", "The USB disk is gone.");
    return device;
  }

  /** Polls until a pool lists a block device of the disk, then takes every such pool, importable or already imported. */
  async #waitForPools(busId: string): Promise<FoundDisk> {
    const { helper, clock, timings, delay } = this.#deps;
    const startedAt = clock().getTime();
    for (;;) {
      const device = await this.#device(busId);
      const [importable, imported] = await Promise.all([helper.call("pool.listImportable", {}), helper.call("pool.listImported", {})]);
      const pools = [...importable.pools, ...imported.pools]
        .filter((pool) => pool.devices.some((name) => device.blockDevices.includes(name)))
        .toSorted((a, b) => a.name.localeCompare(b.name));
      if (pools.length > 0) return { device, pools };
      const waited = clock().getTime() - startedAt;
      if (waited >= timings.wakeLimitMs) throw new Refused("no-pool", "No ZFS pool was found on this disk.");
      await delay(Math.min(timings.wakePollMs, timings.wakeLimitMs - waited));
    }
  }

  /** Refuses the disk unless the expected pool is on it and each pool is a Single Pool NotLost doesn't know yet. */
  #check(pools: readonly ListedPool[], expectedPoolName: string | undefined): void {
    if (expectedPoolName !== undefined && !pools.some((pool) => pool.name === expectedPoolName)) {
      const names = pools.map((pool) => pool.name).join(", ");
      throw new Refused("pool-mismatch", `The pools on this disk are ${names}, not ${expectedPoolName}.`);
    }
    for (const pool of pools) {
      // Devices 0006: a Mirror is refused too until "Mirror pools" adds it.
      if (pool.layout !== "single") {
        throw new Refused("unsupported-layout", `Pool ${pool.name} is not on one disk alone. NotLost does not manage this layout.`);
      }
    }
    this.#checkPoolsNew(pools);
  }

  /** `pool-already-added` for a pool whose GUID is stored, naming the Disks that hold it. */
  #checkPoolsNew(pools: readonly ListedPool[]): void {
    const { db } = this.#deps;
    for (const pool of pools) {
      const known = getPoolByGuid(db, pool.guid);
      if (known === undefined) continue;
      const labels = poolDiskLabels(db, known.id);
      const where = labels === "" ? "" : ` on ${labels}`;
      throw new Refused("pool-already-added", `Pool ${pool.name} is already added${where}.`);
    }
  }

  /** Saves the Disk with every Pool, each with its member on the disk, after checking again that neither is known. */
  #save(addition: DiskAddition, { device, pools }: FoundDisk): string {
    const { db, clock } = this.#deps;
    if (listDisks(db).some((disk) => isAddedDisk(disk, device))) throw new Refused("already-added", "This disk is already added.");
    this.#checkPoolsNew(pools);
    const diskId = randomUUID();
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
        pools: pools.map((pool) => {
          const member = memberOnDevice(pool.members, device);
          return {
            pool: { id: randomUUID(), name: pool.name, guid: pool.guid, layout: "single" },
            members: [
              {
                diskId,
                vdevGuid: member?.vdevGuid ?? null,
                partitionUuid: member?.partitionUuid ?? null,
                partitionNumber: member?.partitionNumber ?? null,
                wholeDisk: member?.wholeDisk ?? null,
              },
            ],
          };
        }),
      },
      clock().toISOString(),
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

/** A pool as the user sees it before confirming: its name, layout, and the Whole disk or Partition it uses here. */
function foundPool(pool: ListedPool, device: UsbDevice): FoundPool {
  const member = memberOnDevice(pool.members, device);
  return {
    name: pool.name,
    guid: pool.guid,
    // `#check` refused every other layout.
    layout: "single",
    wholeDisk: member?.wholeDisk ?? null,
    partitionUuid: member?.partitionUuid ?? null,
    partitionNumber: member?.partitionNumber ?? null,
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
