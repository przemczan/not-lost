import { HEALTH_HOT_CELSIUS, HEALTH_WORN_PERCENT, type SmartAttribute, type SmartReport } from "@notlost/contracts";
import { describe, expect, it } from "vitest";
import { deriveHealth } from "./health.ts";

const AT = "2026-01-01T00:00:00.000Z";

function ata(overrides: Partial<SmartReport> = {}): SmartReport {
  return {
    protocol: "ata",
    passed: true,
    model: "WDC WD40EFRX",
    serial: "WX12",
    firmware: "82.00A82",
    capacityBytes: 4_000_000_000_000,
    temperatureCelsius: 34,
    powerOnHours: 1200,
    powerCycles: 40,
    reallocatedSectors: 0,
    pendingSectors: 0,
    offlineUncorrectable: 0,
    crcErrors: 0,
    lastSelfTest: { result: "passed", description: "Completed without error", atPowerOnHours: 1100 },
    attributes: [],
    nvme: null,
    ...overrides,
  };
}

function nvme(overrides: Partial<NonNullable<SmartReport["nvme"]>> = {}): SmartReport {
  return ata({
    protocol: "nvme",
    reallocatedSectors: null,
    pendingSectors: null,
    offlineUncorrectable: null,
    lastSelfTest: null,
    nvme: { criticalWarning: 0, percentageUsed: 3, availableSparePercent: 100, mediaErrors: 0, ...overrides },
  });
}

function attribute(overrides: Partial<SmartAttribute> = {}): SmartAttribute {
  return {
    id: 5,
    name: "Reallocated_Sector_Ct",
    value: 100,
    worst: 100,
    threshold: 10,
    raw: "0",
    prefailure: true,
    failing: null,
    ...overrides,
  };
}

const health = (report: SmartReport) => deriveHealth({ report, unavailableReason: null, readAt: AT });
const codes = (report: SmartReport) => health(report).reasons.map((reason) => reason.code);

describe("deriveHealth", () => {
  it("is good with no reasons for a healthy ATA or NVMe disk, and keeps the report", () => {
    expect(health(ata())).toEqual({ status: "good", reasons: [], readAt: AT, unavailableReason: null, report: ata() });
    expect(health(nvme())).toMatchObject({ status: "good", reasons: [] });
  });

  it("is good when the disk reports no counts at all", () => {
    const bare = ata({
      passed: null,
      temperatureCelsius: null,
      reallocatedSectors: null,
      pendingSectors: null,
      offlineUncorrectable: null,
      lastSelfTest: null,
    });
    expect(health(bare)).toMatchObject({ status: "good", reasons: [] });
  });

  it.each([
    { name: "the disk's own check failed", report: ata({ passed: false }), code: "smart-failed" },
    { name: "an attribute is failing now", report: ata({ attributes: [attribute({ failing: "now" })] }), code: "attribute-failing" },
    { name: "an NVMe critical warning", report: nvme({ criticalWarning: 4 }), code: "nvme-critical-warning" },
  ])("is failing when $name", ({ report, code }) => {
    expect(health(report).status).toBe("failing");
    expect(codes(report)).toEqual([code]);
  });

  it("is not failing for an attribute that only failed in the past", () => {
    expect(health(ata({ attributes: [attribute({ failing: "past" })] })).status).toBe("good");
  });

  it.each([
    { name: "sectors were reallocated", report: ata({ reallocatedSectors: 12 }), code: "reallocated-sectors" },
    { name: "sectors are pending", report: ata({ pendingSectors: 1 }), code: "pending-sectors" },
    { name: "sectors are uncorrectable", report: ata({ offlineUncorrectable: 3 }), code: "uncorrectable-sectors" },
    {
      name: "the last self-test failed",
      report: ata({ lastSelfTest: { result: "failed", description: "Completed: read failure", atPowerOnHours: 1100 } }),
      code: "self-test-failed",
    },
    { name: "the disk is hot", report: ata({ temperatureCelsius: HEALTH_HOT_CELSIUS }), code: "hot" },
    { name: "an NVMe disk is worn", report: nvme({ percentageUsed: HEALTH_WORN_PERCENT }), code: "worn" },
  ])("is warning when $name", ({ report, code }) => {
    expect(health(report).status).toBe("warning");
    expect(codes(report)).toEqual([code]);
  });

  it("stays good just below the thresholds", () => {
    expect(health(ata({ temperatureCelsius: HEALTH_HOT_CELSIUS - 1 })).status).toBe("good");
    expect(health(nvme({ percentageUsed: HEALTH_WORN_PERCENT - 1 })).status).toBe("good");
    expect(health(ata({ lastSelfTest: { result: "not-completed", description: "Aborted", atPowerOnHours: 1 } })).status).toBe("good");
  });

  it("lists every reason, the failing ones first, with the worst status", () => {
    const report = ata({ reallocatedSectors: 12, temperatureCelsius: 58, passed: false });

    expect(health(report)).toMatchObject({
      status: "failing",
      reasons: [
        { code: "smart-failed", message: "The disk's own check says it is failing." },
        { code: "reallocated-sectors", message: "12 sectors went bad and were moved out of use." },
        { code: "hot", message: "The disk is at 58 °C; 55 °C or more wears it faster." },
      ],
    });
  });

  it("says one sector in the singular", () => {
    expect(health(ata({ reallocatedSectors: 1 })).reasons).toEqual([
      { code: "reallocated-sectors", message: "1 sector went bad and was moved out of use." },
    ]);
  });

  it("is unknown with the reason when the read gave no report", () => {
    expect(deriveHealth({ report: null, unavailableReason: "The USB bridge does not pass SMART through.", readAt: AT })).toEqual({
      status: "unknown",
      reasons: [],
      readAt: AT,
      unavailableReason: "The USB bridge does not pass SMART through.",
      report: null,
    });
  });

  it("is unknown when the saved report no longer reads as a report", () => {
    expect(deriveHealth({ report: { protocol: "scsi" }, unavailableReason: null, readAt: AT })).toMatchObject({
      status: "unknown",
      unavailableReason: "The saved health report could not be read.",
      report: null,
    });
  });
});
