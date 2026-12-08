import {
  addDisk,
  getDisk,
  getPool,
  IN_MEMORY,
  insertPool,
  listDisks,
  listPoolMembers,
  markMemberMissing,
  migrate,
  openDatabase,
  type Database,
  type Db,
  type DiskRow,
  type NewPoolMember,
  type PoolMemberRow,
  type PoolRow,
} from "@notlost/core";
import type { PoolLayout, PoolMember } from "@notlost/host";
import { FakeDiskPreparation, FakeSmartPort, FakeUsbPort, FakeZfsHost, type FakeDatasetSeed } from "@notlost/host/fakes";
import type { AuditRecord } from "../audit/audit-log.ts";
import { createDiskDevices } from "./disk-service.ts";
import { isAddedDisk } from "./recognition.ts";
import { createFakeHelperClient, type FakeHelperClient } from "./testing.ts";
import type { DiskTimings } from "./timings.ts";
import type { DiskDevices } from "./types.ts";

export interface StoredDiskSeed {
  readonly id: string;
  readonly label?: string;
  readonly vendor?: string;
  readonly product?: string;
  readonly serial?: string;
  readonly busId?: string;
  readonly poolName: string;
  readonly guid: string;
  /** Default `pool-<id>`. */
  readonly poolId?: string;
  /** The stored member's vdev GUID; null (the default) as for a Pool migrated from before Pools, until its first wake. */
  readonly vdevGuid?: string | null;
}

/**
 * Saves a Disk with one Single Pool and its one member on the Disk, as Add disk does in part A (devices 0006). For
 * other modules' tests that need a known Disk and Pool in the database without the fake host.
 */
export function seedDisk(db: Db, seed: StoredDiskSeed): { readonly diskId: string; readonly poolId: string } {
  const poolId = seed.poolId ?? `pool-${seed.id}`;
  const vdevGuid = seed.vdevGuid ?? null;
  addDisk(
    db,
    {
      disk: {
        id: seed.id,
        label: seed.label ?? `Disk ${seed.id}`,
        usbVendor: seed.vendor ?? "0781",
        usbProduct: seed.product ?? "5583",
        usbSerial: seed.serial ?? `SERIAL-${seed.id}`,
        usbPort: seed.busId ?? "2-1",
        usbModel: "Fake Disk",
        sizeBytes: 1_000_000_000_000,
      },
      pools: [
        {
          pool: { id: poolId, name: seed.poolName, guid: seed.guid, layout: "single" },
          members: [{ diskId: seed.id, vdevGuid, partitionUuid: null, partitionNumber: null, wholeDisk: vdevGuid === null ? null : true }],
        },
      ],
    },
    new Date().toISOString(),
  );
  return { diskId: seed.id, poolId };
}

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
  /** Imported read-only (devices 0012), as a stale Mirror side opened by hand. Default false. */
  readonly readOnly?: boolean;
  /** The pool shows on the host. Default true; a test adds it later with `addPool()` to model a slow disk. */
  readonly poolPresent?: boolean;
  readonly heldElsewhere?: boolean;
  readonly datasets?: readonly FakeDatasetSeed[];
  /** The pool's leaf devices on the host. Default: one Whole disk member on the first block device. */
  readonly hostMembers?: readonly PoolMember[];
  /** The pool's layout on the host. Default: from `hostMembers`, as the fake host derives it. */
  readonly hostLayout?: PoolLayout;
  /** The stored member's vdev GUID. Default null, as for a migrated Pool: the first wake fills it. */
  readonly storedVdevGuid?: string | null;
  /** False for a disk on the host that is not added yet. Default true. */
  readonly known?: boolean;
}

export interface KnownDisk {
  readonly id: string;
  /** The id of its one Pool, `pool-<id>`. */
  readonly poolId: string;
  readonly busId: string;
  readonly guid: string;
  readonly poolName: string;
  /** Its kernel names on the host, such as `sda`. */
  readonly blockDevices: readonly string[];
  addPool(): void;
}

export interface ExtraPoolSeed {
  /** Default `second<diskId>`. */
  readonly name?: string;
  /** Default `9<the Disk's first Pool's GUID>`. */
  readonly guid?: string;
  /** Default false. */
  readonly imported?: boolean;
  /** The Partition it sits on, on the Disk's first block device. Default 3. */
  readonly partitionNumber?: number;
}

export interface MirrorSeed {
  /** Default `mirror<n>`. */
  readonly poolName?: string;
  /** Default `5<n>`. */
  readonly guid?: string;
  /** Each side's Disk is plugged in. Default both. */
  readonly plugged?: readonly [boolean, boolean];
  /** The host lists each side present; a side not listed is in its `absentMembers`. Default: as plugged in. */
  readonly listed?: readonly [boolean, boolean];
  /** The second side's Disk is added; else its member is stored on no Disk. Default true. */
  readonly secondAdded?: boolean;
  /** Each stored member's `missing_since`. Default none. */
  readonly missingSince?: readonly [string | null, string | null];
  readonly imported?: boolean;
  readonly datasets?: readonly FakeDatasetSeed[];
}

export interface MirrorSide {
  readonly id: string;
  readonly label: string;
  readonly busId: string;
  /** Its member on the host, the whole disk. */
  readonly member: PoolMember;
}

export interface MirrorPool {
  readonly poolId: string;
  readonly poolName: string;
  readonly guid: string;
  readonly sides: readonly [MirrorSide, MirrorSide];
}

/** A Mirror side's stored member: its host member's facts, on its Disk when that is added. */
function storedMemberOf({ id, member }: MirrorSide, added: boolean): NewPoolMember {
  const { disk: _disk, ...facts } = member;
  return { diskId: added ? id : null, ...facts };
}

/** A disk service on the fake host, an in-memory database and a recording audit log. Fake timers drive it. */
export class DiskHarness {
  readonly database: Database = openDatabase(IN_MEMORY);
  readonly usb = new FakeUsbPort();
  /** The disks a mirror disk is attached to, seeded by the fake helper as they are first used. */
  readonly devices = new FakeDiskPreparation();
  readonly zfsHost = new FakeZfsHost({ devices: this.devices });
  readonly smart = new FakeSmartPort();
  readonly client: FakeHelperClient = createFakeHelperClient({
    usb: this.usb,
    zfsHost: this.zfsHost,
    smart: this.smart,
    devices: this.devices,
  });
  readonly audit: AuditRecord[] = [];
  #disks: DiskDevices | undefined;
  #count = 0;

  constructor() {
    migrate(this.database);
    this.client.knowStoredDisks((device) => listDisks(this.database.db).some((disk) => isAddedDisk(disk, device)));
  }

  /** The service. It starts at the first use, so the disks a test adds first are there for the first pass. */
  get disks(): DiskDevices {
    this.#disks ??= this.#create({});
    return this.#disks;
  }

  withTimings(timings: Partial<DiskTimings>): this {
    this.#disks = this.#create(timings);
    return this;
  }

  /** A Disk with its one Single Pool, on the fake host and, unless `known` is false, in the database. */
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
        readOnly: seed.readOnly ?? false,
        heldElsewhere: seed.heldElsewhere ?? false,
        devices: blockDevices,
        ...(seed.hostMembers === undefined ? {} : { members: seed.hostMembers }),
        ...(seed.hostLayout === undefined ? {} : { layout: seed.hostLayout }),
        datasets: seed.datasets ?? [],
      });
    };
    if (seed.poolPresent !== false) addPool();
    const poolId = `pool-${id}`;
    if (seed.known !== false) {
      seedDisk(this.database.db, {
        id,
        ...(seed.label === undefined ? {} : { label: seed.label }),
        vendor,
        product,
        serial,
        busId,
        poolName,
        guid,
        poolId,
        vdevGuid: seed.storedVdevGuid ?? null,
      });
    }
    return { id, poolId, busId, guid, poolName, blockDevices, addPool };
  }

  /**
   * One more Single Pool on an added Disk, on a Partition of its own (number 3 by default): on the fake host and in the
   * database, its stored member's facts unknown until its first wake. Returns its id, `pool-<name>`.
   */
  addPool(disk: KnownDisk, seed: ExtraPoolSeed = {}): string {
    const name = seed.name ?? `second${disk.id}`;
    const guid = seed.guid ?? `9${disk.guid}`;
    const partitionNumber = seed.partitionNumber ?? 3;
    const [device = "sda"] = disk.blockDevices;
    const member = { vdevGuid: `8${guid}`, disk: device, partitionUuid: `part-${partitionNumber}`, partitionNumber, wholeDisk: false };
    this.zfsHost.addPool({ name, guid, imported: seed.imported ?? false, devices: disk.blockDevices, members: [member] });
    const poolId = `pool-${name}`;
    insertPool(
      this.database.db,
      { id: poolId, name, guid, layout: "single" },
      [{ diskId: disk.id, vdevGuid: null, partitionUuid: null, partitionNumber: null, wholeDisk: null }],
      new Date().toISOString(),
    );
    return poolId;
  }

  /**
   * A two-way Mirror Pool across two Disks, each side the whole disk (devices 0006): on the fake host and in the
   * database with its members' facts known, the first side's Disk always added.
   */
  addMirror(seed: MirrorSeed = {}): MirrorPool {
    const n = ++this.#count;
    const poolName = seed.poolName ?? `mirror${n}`;
    const guid = seed.guid ?? `5${n}`;
    const plugged = seed.plugged ?? [true, true];
    const listed = seed.listed ?? plugged;
    const sideOf = (index: 0 | 1): MirrorSide => {
      const id = `disk-${n}${"ab"[index]}`;
      const busId = `3-${n}.${index + 1}`;
      const device = `sdm${n}${"ab"[index]}`;
      if (plugged[index]) {
        const serial = `M${n}-${index}`;
        this.usb.addDevice({ busId, vendor: "0781", product: "5583", serial, bound: seed.imported ?? false, blockDevices: [device] });
      }
      const member = { vdevGuid: `8${n}${index}`, disk: device, partitionUuid: null, partitionNumber: null, wholeDisk: true };
      return { id, label: `Disk ${id}`, busId, member };
    };
    const sides = [sideOf(0), sideOf(1)] as const;
    const present = sides.filter((_, index) => listed[index]);
    this.zfsHost.addPool({
      name: poolName,
      guid,
      imported: seed.imported ?? false,
      devices: present.map((side) => side.member.disk),
      members: present.map((side) => side.member),
      absentMembers: sides.filter((_, index) => !listed[index]).map((side) => side.member.vdevGuid),
      layout: "mirror",
      datasets: seed.datasets ?? [],
    });
    const poolId = `pool-${poolName}`;
    const secondAdded = seed.secondAdded ?? true;
    const now = new Date().toISOString();
    const diskOf = ({ id, label, busId }: MirrorSide, index: number) => ({
      id,
      label,
      usbVendor: "0781",
      usbProduct: "5583",
      usbSerial: `M${n}-${index}`,
      usbPort: busId,
      usbModel: "Fake Disk",
      sizeBytes: 1_000_000_000_000,
    });
    const [first, second] = sides;
    if (secondAdded) addDisk(this.database.db, { disk: diskOf(second, 1), pools: [] }, now);
    addDisk(
      this.database.db,
      {
        disk: diskOf(first, 0),
        pools: [
          {
            pool: { id: poolId, name: poolName, guid, layout: "mirror" },
            members: [storedMemberOf(first, true), storedMemberOf(second, secondAdded)],
          },
        ],
      },
      now,
    );
    sides.forEach((side, index) => {
      const since = seed.missingSince?.[index] ?? null;
      if (since !== null) markMemberMissing(this.database.db, poolId, side.member.vdevGuid, since);
    });
    return { poolId, poolName, guid, sides };
  }

  /** The Disk's row as saved. */
  row(diskId: string): DiskRow | undefined {
    return getDisk(this.database.db, diskId);
  }

  /** The Pool's row as saved. */
  poolRow(poolId: string): PoolRow | undefined {
    return getPool(this.database.db, poolId);
  }

  /** The Pool's members as saved. */
  members(poolId: string): PoolMemberRow[] {
    return listPoolMembers(this.database.db, poolId);
  }

  #create(timings: Partial<DiskTimings>): DiskDevices {
    return createDiskDevices({
      database: this.database,
      helper: this.client,
      audit: { record: (entry) => void this.audit.push(entry) },
      clock: () => new Date(),
      timings,
    });
  }
}
