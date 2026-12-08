import type {
  DiskAddition,
  DiskDetail,
  DiskHealth,
  DiskPreparation,
  DiskState,
  DiskSummary,
  FoundPool,
  PoolDetail,
  PoolScan,
  PoolStatusView,
  PoolSummary,
  PreparationCandidate,
  PreparationPool,
  SmartReport,
  UsbDiskListing,
} from "@notlost/contracts";
import { vi } from "vitest";

export function diskState(overrides: Partial<DiskState> = {}): DiskState {
  return {
    diskId: "d1",
    power: "asleep",
    poolImported: false,
    progress: null,
    problem: null,
    leases: [],
    candidates: [],
    space: null,
    health: null,
    ...overrides,
  };
}

/** A healthy ATA disk's SMART report, with two attributes. */
export function makeSmartReport(overrides: Partial<SmartReport> = {}): SmartReport {
  return {
    protocol: "ata",
    passed: true,
    model: "WDC WD20EARZ",
    serial: "WD-WX12",
    firmware: "80.00A80",
    capacityBytes: 2_000_000_000_000,
    temperatureCelsius: 34,
    powerOnHours: 19_850,
    powerCycles: 1_204,
    reallocatedSectors: 0,
    pendingSectors: 0,
    offlineUncorrectable: 0,
    crcErrors: 0,
    lastSelfTest: { result: "passed", description: "Short offline", atPowerOnHours: 19_800 },
    attributes: [
      { id: 5, name: "Reallocated_Sector_Ct", value: 200, worst: 200, threshold: 140, raw: "0", prefailure: true, failing: null },
      { id: 194, name: "Temperature_Celsius", value: 113, worst: 98, threshold: 0, raw: "34", prefailure: false, failing: null },
    ],
    nvme: null,
    ...overrides,
  };
}

/** An NVMe disk's SMART report, with no attributes. */
export function makeNvmeReport(overrides: Partial<SmartReport> = {}): SmartReport {
  return makeSmartReport({
    protocol: "nvme",
    model: "Samsung SSD 980 1TB",
    reallocatedSectors: null,
    pendingSectors: null,
    offlineUncorrectable: null,
    crcErrors: null,
    lastSelfTest: null,
    attributes: [],
    nvme: { criticalWarning: 0, percentageUsed: 3, availableSparePercent: 100, mediaErrors: 0 },
    ...overrides,
  });
}

export const HEALTH_READ_AT = "2026-12-07T08:00:00.000Z";

/** A disk's health for tests: `good` with a healthy report, unless overridden. */
export function makeHealth(overrides: Partial<DiskHealth> = {}): DiskHealth {
  return { status: "good", reasons: [], readAt: HEALTH_READ_AT, unavailableReason: null, report: makeSmartReport(), ...overrides };
}

/** "Check soon": the disk runs hot. */
export function warningHealth(overrides: Partial<DiskHealth> = {}): DiskHealth {
  return makeHealth({
    status: "warning",
    reasons: [{ code: "hot", message: "The disk was at 57 °C; it should stay under 55 °C." }],
    report: makeSmartReport({ temperatureCelsius: 57 }),
    ...overrides,
  });
}

/** "Replace soon": the disk has reallocated and pending sectors, and an attribute failing now. */
export function failingHealth(overrides: Partial<DiskHealth> = {}): DiskHealth {
  return makeHealth({
    status: "failing",
    reasons: [
      { code: "attribute-failing", message: "Reallocated_Sector_Ct is below its threshold." },
      { code: "pending-sectors", message: "8 sectors are waiting to be moved out of use." },
    ],
    report: makeSmartReport({
      reallocatedSectors: 24,
      pendingSectors: 8,
      attributes: [
        { id: 5, name: "Reallocated_Sector_Ct", value: 120, worst: 120, threshold: 140, raw: "24", prefailure: true, failing: "now" },
        { id: 197, name: "Current_Pending_Sector", value: 200, worst: 199, threshold: 0, raw: "8", prefailure: false, failing: "past" },
      ],
    }),
    ...overrides,
  });
}

/** "Unknown": the read gave no SMART data. */
export function unknownHealth(overrides: Partial<DiskHealth> = {}): DiskHealth {
  return makeHealth({
    status: "unknown",
    unavailableReason: "The USB adapter doesn't pass SMART data through",
    report: null,
    ...overrides,
  });
}

/** The Pool id the tests give a Disk's one Pool: "p1" for the Disk "d1". */
export const poolIdOf = (diskId: string) => diskId.replace(/^d/, "p");

/** A Single Pool "tank" on the Disk "d1" for tests, not imported. */
export function makePool(overrides: Partial<PoolSummary> = {}): PoolSummary {
  return {
    id: "p1",
    name: "tank",
    guid: "1234567890123456789",
    layout: "single",
    members: [
      {
        diskId: "d1",
        diskLabel: "Backup A",
        partitionUuid: null,
        partitionNumber: null,
        wholeDisk: true,
        vdevGuid: null,
        missingSince: null,
      },
    ],
    state: "not-imported",
    problem: null,
    space: null,
    leases: [],
    scan: null,
    readOnly: null,
    ...overrides,
  };
}

/** A Single Pool on Partition `partitionNumber` of the Disk "d1" ("Backup A"), not imported. */
export function makePartitionPool(partitionNumber: number, overrides: Partial<PoolSummary> = {}): PoolSummary {
  return makePool({
    members: [
      {
        diskId: "d1",
        diskLabel: "Backup A",
        partitionUuid: `part-${partitionNumber}`,
        partitionNumber,
        wholeDisk: false,
        vdevGuid: null,
        missingSince: null,
      },
    ],
    ...overrides,
  });
}

/** Two Pools on Partitions 1 and 2 of the Disk "d1": "p1" `tank` and "p2" `media`, both not imported. */
export function makeTwoPools(overrides: Partial<PoolSummary> = {}): [PoolSummary, PoolSummary] {
  return [
    makePartitionPool(1, { id: "p1", name: "tank", guid: "1111111111111111111", ...overrides }),
    makePartitionPool(2, { id: "p2", name: "media", guid: "2222222222222222222", ...overrides }),
  ];
}

/** A PoolDetail for tests: `makePool` with when it was stored. */
export function makePoolDetail(overrides: Partial<PoolDetail> = {}): PoolDetail {
  return {
    ...makePool(),
    createdAt: "2026-11-01T09:00:00.000Z",
    destroy: { blocked: null, jobCount: 0, disksForgotten: [{ id: "d1", label: "Backup A" }] },
    ...overrides,
  };
}

/** A finished scrub with no errors, for tests. */
export function makeScan(overrides: Partial<PoolScan> = {}): PoolScan {
  return {
    kind: "scrub",
    state: "finished",
    progress: 1,
    startedAt: "2026-12-03T02:00:00.000Z",
    finishedAt: "2026-12-03T08:12:00.000Z",
    bytesRepaired: 0,
    errors: 0,
    ...overrides,
  };
}

/** An imported Pool's status for tests: Online, its one disk "Backup A" with no errors, never scrubbed. */
export function makePoolStatus(overrides: Partial<PoolStatusView> = {}): PoolStatusView {
  return {
    state: "online",
    members: [
      {
        vdevGuid: "111",
        diskId: "d1",
        diskLabel: "Backup A",
        device: "sdb",
        state: "online",
        readErrors: 0,
        writeErrors: 0,
        checksumErrors: 0,
        missingSince: null,
        replacing: null,
      },
    ],
    scan: null,
    dataErrors: 0,
    message: null,
    readAt: "2026-12-07T10:00:00.000Z",
    ...overrides,
  };
}

/**
 * A DiskDetail for tests: an asleep disk "Backup A"; `state` overrides merge into its state. Its one Pool is
 * `poolIdOf(id)`, named as `poolName`, imported, spaced and leased as its state says, unless `pools` is given.
 */
export function makeDisk(overrides: Partial<Omit<DiskDetail, "state">> & { state?: Partial<DiskState> } = {}): DiskDetail {
  const { state, ...rest } = overrides;
  const id = rest.id ?? "d1";
  const full = diskState({ diskId: id, ...state });
  const label = rest.label ?? "Backup A";
  const poolName = rest.poolName === undefined ? "tank" : rest.poolName;
  const pool = makePool({
    id: poolIdOf(id),
    name: poolName ?? "tank",
    guid: rest.poolGuid ?? "1234567890123456789",
    members: [
      { diskId: id, diskLabel: label, partitionUuid: null, partitionNumber: null, wholeDisk: true, vdevGuid: null, missingSince: null },
    ],
    state: full.poolImported ? "imported" : "not-imported",
    space: full.space,
    leases: full.leases,
  });
  return {
    id,
    label: "Backup A",
    model: "WD Elements 2TB",
    poolName: "tank",
    poolGuid: "1234567890123456789",
    usbVendor: "1058",
    usbProduct: "2621",
    usbSerial: "WX12",
    fingerprint: "1058:2621:WX12",
    usbPort: "2-1",
    sizeBytes: 2_000_000_000_000,
    sleepWhenIdle: true,
    spinDownOnSleep: true,
    lastWokenAt: "2026-12-06T08:00:00.000Z",
    pools: poolName === null ? [] : [pool],
    remove: {
      blocked: null,
      poolsRemoved: poolName === null ? [] : [{ id: pool.id, name: pool.name, jobCount: 0 }],
      poolsKept: [],
      jobCount: 0,
    },
    ...rest,
    state: full,
  };
}

export function summaryOf(disk: DiskDetail): DiskSummary {
  return { id: disk.id, label: disk.label, model: disk.model, poolName: disk.poolName, state: disk.state, pools: disk.pools };
}

export function makeUsbDisk(overrides: Partial<UsbDiskListing> = {}): UsbDiskListing {
  return {
    busId: "2-1",
    vendor: "1058",
    product: "2621",
    serial: "WX12",
    model: "WD Elements 2TB",
    sizeBytes: 2_000_000_000_000,
    bound: false,
    addedAs: null,
    ...overrides,
  };
}

/** A pool Add disk found: "tank", Single, on the whole disk. */
export function makeFoundPool(overrides: Partial<FoundPool> = {}): FoundPool {
  return {
    name: "tank",
    guid: "1234567890123456789",
    layout: "single",
    wholeDisk: true,
    partitionUuid: null,
    partitionNumber: null,
    mirroredWith: null,
    otherDiskNotAdded: false,
    ...overrides,
  };
}

export function makeAddition(overrides: Partial<DiskAddition> = {}): DiskAddition {
  return {
    additionId: "a1",
    busId: "2-1",
    label: "Backup A",
    status: "running",
    step: "powering-on",
    diskId: null,
    pools: [],
    refusal: null,
    ...overrides,
  };
}

/** A USB disk Prepare a disk offers: an empty WD Elements 25A3 of 4 TB on port 2-1. */
export function makeCandidate(overrides: Partial<PreparationCandidate> = {}): PreparationCandidate {
  return {
    busId: "2-1",
    vendor: "1058",
    product: "Elements 25A3",
    serial: "WX44",
    model: "WD Elements 25A3",
    sizeBytes: 4_000_000_000_000,
    layout: { empty: true, partitions: 0, fileSystems: [], pools: [] },
    blocked: null,
    ...overrides,
  };
}

/** A Pool row of the Pools step: Partition 1 of 1 TB, not named yet. */
export function makePreparationPool(overrides: Partial<PreparationPool> = {}): PreparationPool {
  return { partition: 1, sizeBytes: 1_000_000_000_000, name: null, status: "waiting", message: null, guid: null, ...overrides };
}

/** The preparation of the disk on 2-1, at Wipe: nothing done yet, an old ext4 partition and the pool `old-backup` on it. */
export function makePreparation(overrides: Partial<DiskPreparation> = {}): DiskPreparation {
  return {
    busId: "2-1",
    disk: { vendor: "1058", product: "Elements 25A3", serial: "WX44", model: "WD Elements 25A3", sizeBytes: 4_000_000_000_000 },
    step: "wipe",
    beingPrepared: false,
    startAgain: false,
    diskGone: false,
    partitions: [
      { number: 1, uuid: "a1", typeGuid: "0FC63DAF", startBytes: 1_048_576, sizeBytes: 500_000_000_000, fileSystem: "ext4", label: null },
      {
        number: 2,
        uuid: "a2",
        typeGuid: "6A898CC3",
        startBytes: 500_001_048_576,
        sizeBytes: 3_500_000_000_000,
        fileSystem: "zfs_member",
        label: "old-backup",
      },
    ],
    poolsFound: ["old-backup"],
    wiped: null,
    wholeDisk: false,
    pools: [],
    createdPools: [],
    activity: null,
    addition: null,
    takenPoolNames: ["tank"],
    ...overrides,
  };
}

/** A stand-in for the browser's EventSource that tests drive by hand. */
export class MockEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static instances: MockEventSource[] = [];
  readonly url: string;
  readyState: number = MockEventSource.CONNECTING;
  closed = false;
  private readonly listeners = new Map<string, Set<(event: Event) => void>>();

  constructor(url: string) {
    this.url = url;
    MockEventSource.instances.push(this);
  }

  addEventListener(type: string, listener: (event: Event) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  close(): void {
    this.closed = true;
    this.readyState = MockEventSource.CLOSED;
  }

  open(): void {
    this.readyState = MockEventSource.OPEN;
    this.fire(new Event("open"));
  }

  /** The connection dropped; the browser reconnects by itself. */
  fail(): void {
    this.readyState = MockEventSource.CONNECTING;
    this.fire(new Event("error"));
  }

  /** The browser gave up, as on an HTTP error or a response that isn't an event stream: it won't reconnect. */
  giveUp(): void {
    this.readyState = MockEventSource.CLOSED;
    this.fire(new Event("error"));
  }

  /** Sends a named event, with `data` as its JSON. */
  emit(name: string, data: unknown): void {
    this.fire(new MessageEvent(name, { data: JSON.stringify(data) }));
  }

  private fire(event: Event): void {
    for (const listener of this.listeners.get(event.type) ?? []) listener(event);
  }

  /** The newest stream opened to this path (the query string aside), when the app has several open. */
  static at(path: string): MockEventSource {
    const source = MockEventSource.instances.findLast((item) => item.url.split("?")[0] === path);
    if (source === undefined) throw new Error(`No EventSource was opened to ${path}.`);
    return source;
  }

  static latest(): MockEventSource {
    const source = MockEventSource.instances.at(-1);
    if (source === undefined) throw new Error("No EventSource was opened.");
    return source;
  }
}

export function installEventSource(): void {
  MockEventSource.instances = [];
  vi.stubGlobal("EventSource", MockEventSource);
}
