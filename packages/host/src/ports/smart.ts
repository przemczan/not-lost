/** Where an ATA attribute is failing: `now` when its value is at or below its threshold, `past` when it once was. */
export type SmartAttributeFailing = "now" | "past";

/** One row of a disk's ATA SMART attribute table. */
export interface SmartAttribute {
  readonly id: number;
  readonly name: string;
  /** Normalised value, usually 1–253: higher is better. */
  readonly value: number;
  readonly worst: number;
  /** The disk counts as failing this attribute at or below this value; 0 means it never fails on it. */
  readonly threshold: number;
  /** The raw value as smartctl prints it, such as `34 (Min/Max 20/41)`. */
  readonly raw: string;
  /** A prefailure attribute's failure predicts the disk failing; the others only show age or use. */
  readonly prefailure: boolean;
  readonly failing: SmartAttributeFailing | null;
}

/** How the disk's last self-test ended: `not-completed` for one aborted, interrupted or still running. */
export type SmartSelfTestResult = "passed" | "failed" | "not-completed";

export interface SmartSelfTest {
  readonly result: SmartSelfTestResult;
  /** The disk's own words, such as `Completed without error`. */
  readonly description: string;
  /** The disk's powered-on hours when the test ran. */
  readonly atPowerOnHours: number | null;
}

/** The NVMe health log, for an NVMe disk behind a USB bridge that passes it through. */
export interface SmartNvmeHealth {
  /** The critical warning bit field: anything but 0 means the drive says it is in trouble. */
  readonly criticalWarning: number;
  /** The drive's own estimate of its rated life used, in percent; can pass 100. */
  readonly percentageUsed: number | null;
  readonly availableSparePercent: number | null;
  readonly mediaErrors: number | null;
}

/**
 * What a disk says about its own health. Every count is null when the disk doesn't report it. For an NVMe disk the
 * ATA counts and the attribute table are empty and `nvme` is set.
 */
export interface SmartReport {
  readonly protocol: "ata" | "nvme";
  /** The disk's overall self-assessment; null when it gives none. */
  readonly passed: boolean | null;
  readonly model: string | null;
  readonly serial: string | null;
  readonly firmware: string | null;
  readonly capacityBytes: number | null;
  readonly temperatureCelsius: number | null;
  readonly powerOnHours: number | null;
  readonly powerCycles: number | null;
  /** Attribute 5. */
  readonly reallocatedSectors: number | null;
  /** Attribute 197. */
  readonly pendingSectors: number | null;
  /** Attribute 198. */
  readonly offlineUncorrectable: number | null;
  /** Attribute 199: errors on the link between the disk and its adapter, usually the cable or the bridge. */
  readonly crcErrors: number | null;
  readonly lastSelfTest: SmartSelfTest | null;
  readonly attributes: readonly SmartAttribute[];
  readonly nvme: SmartNvmeHealth | null;
}

/** A SMART read: the report, or why the disk gave none, in plain words (such as an adapter without pass-through). */
export type SmartReading =
  { readonly kind: "report"; readonly report: SmartReport } | { readonly kind: "unavailable"; readonly reason: string };

export interface SmartPort {
  /**
   * Reads one disk's SMART data. `blockDevice` is a kernel name from `UsbPort.listDisks`, such as `sdb`; throws
   * `InvalidBlockDevice` for any other name, before anything is run. A disk that answers without SMART data resolves
   * `unavailable`; only a command that can't run or times out throws.
   */
  read(blockDevice: string): Promise<SmartReading>;
}
