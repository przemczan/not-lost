import { getDisk, IN_MEMORY, insertDisk, migrate, openDatabase, type Database, type DiskRow } from "@notlost/core";
import { FakeSmartPort, FakeUsbPort, FakeZfsHost, type FakeDatasetSeed } from "@notlost/host/fakes";
import type { AuditRecord } from "../audit/audit-log.ts";
import { createDiskDevices } from "./disk-service.ts";
import { createFakeHelperClient, type FakeHelperClient } from "./testing.ts";
import type { DiskTimings } from "./timings.ts";
import type { DiskDevices } from "./types.ts";

export interface KnownDiskSeed {
  readonly id?: string;
  readonly label?: string;
  readonly busId?: string;
  readonly vendor?: string;
  readonly product?: string;
  readonly serial?: string;
  readonly poolName?: string;
  readonly guid?: string;
  readonly blockDevices?: readonly string[];
  /** Plugged in. Default true. */
  readonly plugged?: boolean;
  readonly bound?: boolean;
  readonly imported?: boolean;
  /** The pool shows on the host. Default true; a test adds it later with `addPool()` to model a slow disk. */
  readonly poolPresent?: boolean;
  readonly heldElsewhere?: boolean;
  readonly datasets?: readonly FakeDatasetSeed[];
  /** False for a disk on the host that is not added yet. Default true. */
  readonly known?: boolean;
}

export interface KnownDisk {
  readonly id: string;
  readonly busId: string;
  readonly guid: string;
  readonly poolName: string;
  addPool(): void;
}

/** A disk service on the fake host, an in-memory database and a recording audit log. Fake timers drive it. */
export class DiskHarness {
  readonly database: Database = openDatabase(IN_MEMORY);
  readonly usb = new FakeUsbPort();
  readonly zfsHost = new FakeZfsHost();
  readonly smart = new FakeSmartPort();
  readonly client: FakeHelperClient = createFakeHelperClient({ usb: this.usb, zfsHost: this.zfsHost, smart: this.smart });
  readonly audit: AuditRecord[] = [];
  #disks: DiskDevices | undefined;
  #count = 0;

  constructor() {
    migrate(this.database);
  }

  /** The service. It starts at the first use, so the disks a test adds first are there for the first pass. */
  get disks(): DiskDevices {
    this.#disks ??= createDiskDevices({
      database: this.database,
      helper: this.client,
      audit: { record: (entry) => void this.audit.push(entry) },
      clock: () => new Date(),
    });
    return this.#disks;
  }

  withTimings(timings: Partial<DiskTimings>): this {
    this.#disks = createDiskDevices({
      database: this.database,
      helper: this.client,
      audit: { record: (entry) => void this.audit.push(entry) },
      clock: () => new Date(),
      timings,
    });
    return this;
  }

  add(seed: KnownDiskSeed = {}): KnownDisk {
    const n = ++this.#count;
    const id = seed.id ?? `disk-${n}`;
    const busId = seed.busId ?? `2-${n}`;
    const poolName = seed.poolName ?? `pool${n}`;
    const guid = seed.guid ?? String(1000 + n);
    const blockDevices = seed.blockDevices ?? [`sd${String.fromCharCode(96 + n)}`];
    const vendor = seed.vendor ?? "0781";
    const product = seed.product ?? "5583";
    const serial = seed.serial ?? `SERIAL${n}`;
    if (seed.plugged !== false) {
      this.usb.addDevice({ busId, vendor, product, serial, bound: seed.bound ?? seed.imported ?? false, blockDevices });
    }
    const addPool = (): void => {
      this.zfsHost.addPool({
        name: poolName,
        guid,
        imported: seed.imported ?? false,
        heldElsewhere: seed.heldElsewhere ?? false,
        devices: blockDevices,
        datasets: seed.datasets ?? [],
      });
    };
    if (seed.poolPresent !== false) addPool();
    if (seed.known !== false) this.#insert(seed, { id, busId, poolName, guid, vendor, product, serial });
    return { id, busId, guid, poolName, addPool };
  }

  #insert(
    seed: KnownDiskSeed,
    {
      id,
      busId,
      poolName,
      guid,
      vendor,
      product,
      serial,
    }: Record<"id" | "busId" | "poolName" | "guid" | "vendor" | "product" | "serial", string>,
  ): void {
    insertDisk(
      this.database.db,
      {
        id,
        label: seed.label ?? `Disk ${id}`,
        usbVendor: vendor,
        usbProduct: product,
        usbSerial: serial,
        usbPort: busId,
        usbModel: "Fake Disk",
        sizeBytes: 1_000_000_000_000,
        poolName,
        poolGuid: guid,
      },
      new Date().toISOString(),
    );
  }

  /** The row as saved. */
  row(diskId: string): DiskRow | undefined {
    return getDisk(this.database.db, diskId);
  }
}
