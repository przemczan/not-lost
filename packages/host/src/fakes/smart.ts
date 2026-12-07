import { InvalidBlockDevice } from "../errors.ts";
import type { SmartPort, SmartReading, SmartReport } from "../ports/smart.ts";
import { KERNEL_DISK_NAME } from "../ports/usb.ts";
import { FailureInjector } from "./failure.ts";

export type FakeSmartOperation = "read";

/** A healthy SATA disk's report, as a USB bridge with pass-through gives it; `overrides` replace whole fields. */
export function healthySmartReport(overrides: Partial<SmartReport> = {}): SmartReport {
  return {
    protocol: "ata",
    passed: true,
    model: "Fake Disk",
    serial: "FAKE0001",
    firmware: "1.0",
    capacityBytes: 1_000_000_000_000,
    temperatureCelsius: 34,
    powerOnHours: 1200,
    powerCycles: 40,
    reallocatedSectors: 0,
    pendingSectors: 0,
    offlineUncorrectable: 0,
    crcErrors: 0,
    lastSelfTest: { result: "passed", description: "Completed without error", atPowerOnHours: 1100 },
    attributes: [
      { id: 5, name: "Reallocated_Sector_Ct", value: 200, worst: 200, threshold: 140, raw: "0", prefailure: true, failing: null },
      { id: 197, name: "Current_Pending_Sector", value: 200, worst: 200, threshold: 0, raw: "0", prefailure: false, failing: null },
    ],
    nvme: null,
    ...overrides,
  };
}

export class FakeSmartPort implements SmartPort {
  readonly failures = new FailureInjector();
  /** Kernel names read, in order; a refused name or an injected failure is not logged. */
  readonly reads: string[] = [];
  private readonly readings = new Map<string, SmartReading>();
  private fallback: SmartReading = { kind: "report", report: healthySmartReport() };

  /** What `read` answers for one disk from now on. */
  setReading(blockDevice: string, reading: SmartReading): void {
    this.readings.set(blockDevice, reading);
  }

  /** A report for one disk: the healthy one with `overrides`. */
  setReport(blockDevice: string, overrides: Partial<SmartReport> = {}): void {
    this.setReading(blockDevice, { kind: "report", report: healthySmartReport(overrides) });
  }

  /** What `read` answers for every disk without a reading of its own; a healthy ATA report until set. */
  setDefaultReading(reading: SmartReading): void {
    this.fallback = reading;
  }

  async read(blockDevice: string): Promise<SmartReading> {
    if (!KERNEL_DISK_NAME.test(blockDevice)) throw new InvalidBlockDevice(blockDevice);
    this.failures.check("read");
    this.reads.push(blockDevice);
    return this.readings.get(blockDevice) ?? this.fallback;
  }
}
