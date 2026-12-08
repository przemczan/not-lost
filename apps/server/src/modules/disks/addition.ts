import { randomUUID } from "node:crypto";
import type { AdditionRefusalCode, AdditionStep, DiskAddition, HelperResult } from "@notlost/contracts";
import { addDisk, listDisks, listPools, type Db } from "@notlost/core";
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

class Refused extends Error {
  readonly code: AdditionRefusalCode;

  constructor(code: AdditionRefusalCode, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Add disk (devices 0001, 0006): bind the disk if needed, wait until a pool lists it, save the Disk with its one Pool
 * and that Pool's member on it, and put the disk in the power state it was found in. The additions live in memory, by id.
 */
export class Additions {
  readonly #deps: AdditionDeps;
  readonly #additions = new Map<string, DiskAddition>();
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

  /** Checks the request, then adds the disk in the background. */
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
      poolName: null,
      poolGuid: null,
      refusal: null,
    });
    void this.#deps.queue.run(`usb:${request.busId}`, () => this.#add(additionId, request, label));
    return additionId;
  }

  async #add(additionId: string, request: AdditionRequest, label: string): Promise<void> {
    const { helper, mutate } = this.#deps;
    const { busId, expectedPoolName } = request;
    let boundByUs = false;
    let outcome: { diskId: string; pool: ListedPool } | undefined;
    let failure: unknown;
    try {
      const device = await this.#device(busId);
      if (!device.bound) {
        this.#step(additionId, "powering-on");
        await mutate(() => helper.call("usb.bind", { busId }));
        boundByUs = true;
      }
      this.#step(additionId, "waiting-for-pool");
      const { device: current, pool } = await this.#waitForPool(busId);
      this.#step(additionId, "finding-pool");
      if (expectedPoolName !== undefined && pool.name !== expectedPoolName) {
        throw new Refused("pool-mismatch", `The pool on this disk is ${pool.name}, not ${expectedPoolName}.`);
      }
      outcome = { diskId: this.#save({ device: current, pool, label, busId }), pool };
    } catch (error) {
      failure = error;
    }
    // A disk the addition woke goes back to sleep, whatever came of it. A failure here leaves the disk bound.
    if (boundByUs) await mutate(() => helper.call("usb.unbind", { busId })).catch(() => undefined);
    if (outcome === undefined) {
      this.#refuse(additionId, failure);
      return;
    }
    this.#update(additionId, {
      status: "found",
      step: null,
      diskId: outcome.diskId,
      poolName: outcome.pool.name,
      poolGuid: outcome.pool.guid,
    });
    this.#deps.onDiskAdded(outcome.diskId);
  }

  async #device(busId: string): Promise<UsbDevice> {
    const { devices } = await this.#deps.helper.call("usb.list", {});
    const device = devices.find((candidate) => candidate.busId === busId);
    if (device === undefined) throw new Refused("not-listed", "The USB disk is gone.");
    return device;
  }

  /** Polls until a pool lists a block device of the disk, importable or already imported. */
  async #waitForPool(busId: string): Promise<{ device: UsbDevice; pool: ListedPool }> {
    const { helper, clock, timings, delay } = this.#deps;
    const startedAt = clock().getTime();
    for (;;) {
      const device = await this.#device(busId);
      const [importable, imported] = await Promise.all([helper.call("pool.listImportable", {}), helper.call("pool.listImported", {})]);
      const pools = [...importable.pools, ...imported.pools].filter((pool) =>
        pool.devices.some((name) => device.blockDevices.includes(name)),
      );
      if (pools.length > 1) throw new Refused("several-pools", "This disk has more than one pool. A disk may have only one.");
      const [pool] = pools;
      if (pool !== undefined) return { device, pool };
      const waited = clock().getTime() - startedAt;
      if (waited >= timings.wakeLimitMs) throw new Refused("no-pool", "No ZFS pool was found on this disk.");
      await delay(Math.min(timings.wakePollMs, timings.wakeLimitMs - waited));
    }
  }

  #save({ device, pool, label, busId }: { device: UsbDevice; pool: ListedPool; label: string; busId: string }): string {
    const { db, clock } = this.#deps;
    if (listPools(db).some((known) => known.guid === pool.guid))
      throw new Refused("already-added", "This pool is already added as a disk.");
    // Part A of devices 0006: a Disk with one Single Pool. The contracts have no refusal for a layout yet.
    if (pool.layout !== "single") {
      throw new Refused("failed", `Pool ${pool.name} is not on one disk alone. NotLost does not manage this layout.`);
    }
    const member = memberOnDevice(pool.members, device);
    const diskId = randomUUID();
    addDisk(
      db,
      {
        disk: {
          id: diskId,
          label: checkLabel(db, label),
          usbVendor: device.vendor,
          usbProduct: device.product,
          usbSerial: device.serial,
          usbPort: busId,
          usbModel: device.model,
          sizeBytes: device.sizeBytes,
        },
        pools: [
          {
            pool: { id: randomUUID(), name: pool.name, guid: pool.guid, layout: "single" },
            members: [
              {
                diskId,
                vdevGuid: member?.vdevGuid ?? null,
                partitionUuid: member?.partitionUuid ?? null,
                wholeDisk: member?.wholeDisk ?? null,
              },
            ],
          },
        ],
      },
      clock().toISOString(),
    );
    return diskId;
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

function refusalOf(error: DiskError): { code: AdditionRefusalCode; message: string } {
  const code = error.code === "helper-unavailable" || error.code === "already-added" || error.code === "not-listed" ? error.code : "failed";
  return { code, message: error.message };
}
