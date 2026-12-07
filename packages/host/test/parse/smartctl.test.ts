import { describe, expect, it } from "vitest";
import {
  ADAPTER_WITHOUT_PASS_THROUGH,
  DISK_WITHOUT_SMART,
  SMART_TURNED_OFF,
  parseSmartctlOutput,
  smartctlOutcome,
  type SmartctlOutput,
} from "../../src/real/parse/smartctl.ts";
import { readFixture } from "../support/fixture.ts";

function parsed(name: string): SmartctlOutput {
  const output = parseSmartctlOutput(readFixture(`smartctl/${name}`));
  if (output === null) throw new Error(`${name} did not parse`);
  return output;
}

const report = (name: string) => parsed(name).report;

function nvmeSelfTestResult(value: number) {
  const output = parseSmartctlOutput(
    JSON.stringify({
      device: { protocol: "NVMe" },
      nvme_smart_health_information_log: { critical_warning: 4 },
      nvme_self_test_log: { table: [{ self_test_result: { value, string: "x" }, power_on_hours: 9 }] },
    }),
  );
  return output?.report?.lastSelfTest?.result;
}

describe("parseSmartctlOutput", () => {
  it("reads a healthy SATA disk through a SAT bridge", () => {
    const result = report("sat-healthy.txt");
    expect(result).toMatchObject({
      protocol: "ata",
      passed: true,
      model: "WDC WD40EFRX-68N32N0",
      serial: "WD-WCC7K4XYZ123",
      firmware: "82.00A82",
      capacityBytes: 4_000_787_030_016,
      temperatureCelsius: 34,
      powerOnHours: 31245,
      powerCycles: 112,
      reallocatedSectors: 0,
      pendingSectors: 0,
      offlineUncorrectable: 0,
      crcErrors: 0,
      lastSelfTest: { result: "passed", description: "Completed without error", atPowerOnHours: 31200 },
      nvme: null,
    });
    expect(result?.attributes).toHaveLength(16);
    expect(result?.attributes[3]).toEqual({
      id: 5,
      name: "Reallocated_Sector_Ct",
      value: 200,
      worst: 200,
      threshold: 140,
      raw: "0",
      prefailure: true,
      failing: null,
    });
  });

  it("reads the sector counts of a worn disk, an attribute that failed in the past and an interrupted self-test", () => {
    const result = report("sat-worn.txt");
    expect(result).toMatchObject({
      passed: true,
      reallocatedSectors: 48,
      pendingSectors: 8,
      offlineUncorrectable: 8,
      crcErrors: 2,
      temperatureCelsius: 39,
      lastSelfTest: { result: "not-completed", description: "Interrupted (host reset)", atPowerOnHours: 16002 },
    });
    expect(result?.attributes.find((attribute) => attribute.id === 190)).toMatchObject({ failing: "past", raw: "39 (Min/Max 18/60)" });
  });

  it("reads a failing disk, and its temperature from attribute 194 when smartctl gives none", () => {
    const result = report("sat-failed.txt");
    expect(result).toMatchObject({
      passed: false,
      reallocatedSectors: 2960,
      pendingSectors: 1200,
      offlineUncorrectable: 312,
      temperatureCelsius: 41,
      lastSelfTest: { result: "failed", description: "Completed: read failure", atPowerOnHours: 10409 },
    });
    expect(result?.attributes.filter((attribute) => attribute.failing === "now").map((attribute) => attribute.id)).toEqual([1, 5]);
  });

  it("reads an NVMe disk behind a JMicron bridge", () => {
    expect(report("auto-nvme-jmicron.txt")).toEqual({
      protocol: "nvme",
      passed: true,
      model: "Samsung SSD 970 EVO Plus 1TB",
      serial: "S4EWNX0R123456A",
      firmware: "2B2QEXM7",
      capacityBytes: 1_000_204_886_016,
      temperatureCelsius: 38,
      powerOnHours: 5120,
      powerCycles: 412,
      reallocatedSectors: null,
      pendingSectors: null,
      offlineUncorrectable: null,
      crcErrors: null,
      lastSelfTest: { result: "passed", description: "Completed without error", atPowerOnHours: 5101 },
      attributes: [],
      nvme: { criticalWarning: 0, percentageUsed: 3, availableSparePercent: 100, mediaErrors: 0 },
    });
  });

  it("finds no report, and keeps the messages, when the bridge passes nothing through", () => {
    expect(parsed("sat-no-pass-through.txt")).toEqual({
      protocol: "ATA",
      smartAvailable: null,
      smartEnabled: null,
      messages: [
        "Read Device Identity failed: scsi error unsupported field in scsi command",
        "If this is a USB connected device, look at the various --device=TYPE variants",
      ],
      report: null,
    });
    expect(parsed("auto-unknown-bridge.txt")).toMatchObject({ protocol: null, report: null });
    expect(parsed("auto-scsi-only.txt")).toMatchObject({ protocol: "SCSI", smartAvailable: false, report: null });
    expect(parsed("sat-no-smart.txt")).toMatchObject({ protocol: "ATA", smartAvailable: false, report: null });
  });

  it("is null for output that is not a JSON object", () => {
    expect(parseSmartctlOutput("")).toBeNull();
    expect(parseSmartctlOutput("smartctl: unrecognized option '--json'")).toBeNull();
    expect(parseSmartctlOutput("[1, 2]")).toBeNull();
  });

  it("skips fields of the wrong type instead of trusting them", () => {
    const output = parseSmartctlOutput(
      JSON.stringify({
        device: { protocol: "ATA" },
        smart_status: { passed: "yes" },
        model_name: 42,
        temperature: { current: "hot" },
        ata_smart_attributes: {
          table: [
            { id: 5, name: "Reallocated_Sector_Ct", value: 100, raw: { value: "7" } },
            { id: "197", value: 100 },
            { id: 190, value: 70, raw: { string: "30 (Min/Max 20/40)" } },
            null,
          ],
        },
        ata_smart_self_test_log: { standard: { table: "none" } },
      }),
    );
    expect(output?.report).toMatchObject({
      passed: null,
      model: null,
      temperatureCelsius: 30,
      reallocatedSectors: null,
      pendingSectors: null,
      lastSelfTest: null,
      attributes: [
        { id: 5, name: "Reallocated_Sector_Ct", value: 100, worst: 100, threshold: 0, raw: "", prefailure: false, failing: null },
        { id: 190, name: "Attribute 190", value: 70, worst: 70, threshold: 0, raw: "30 (Min/Max 20/40)", prefailure: false, failing: null },
      ],
    });
  });

  it("reads an NVMe self-test that failed or was aborted", () => {
    expect([0, 1, 5, 7, 8].map(nvmeSelfTestResult)).toEqual(["passed", "not-completed", "failed", "failed", "not-completed"]);
  });
});

describe("smartctlOutcome", () => {
  it("is the report whatever bits 2 to 7 of the exit status say", () => {
    expect(smartctlOutcome(216, parsed("sat-failed.txt")).kind).toBe("report");
    expect(smartctlOutcome(64, parsed("sat-worn.txt")).kind).toBe("report");
  });

  it("is no pass-through for a refused SAT command, an unknown bridge or a SCSI-only bridge", () => {
    expect(smartctlOutcome(2, parsed("sat-no-pass-through.txt"))).toEqual({ kind: "no-pass-through" });
    expect(smartctlOutcome(1, parsed("auto-unknown-bridge.txt"))).toEqual({ kind: "no-pass-through" });
    expect(smartctlOutcome(4, parsed("auto-scsi-only.txt"))).toEqual({ kind: "no-pass-through" });
  });

  it("is unavailable when the disk answers but has no SMART, or has it turned off", () => {
    expect(smartctlOutcome(4, parsed("sat-no-smart.txt"))).toEqual({ kind: "unavailable", reason: DISK_WITHOUT_SMART });
    const off = parseSmartctlOutput(JSON.stringify({ device: { protocol: "ATA" }, smart_support: { available: true, enabled: false } }));
    expect(smartctlOutcome(4, off)).toEqual({ kind: "unavailable", reason: SMART_TURNED_OFF });
  });

  it("fails on output that is not JSON, a bad command line or a device it may not open", () => {
    expect(smartctlOutcome(1, null).kind).toBe("failed");
    const badOption = parseSmartctlOutput(JSON.stringify({ smartctl: { messages: [{ string: "Invalid argument to -d: foo" }] } }));
    expect(smartctlOutcome(1, badOption)).toEqual({ kind: "failed", detail: "Invalid argument to -d: foo" });
    const denied = parseSmartctlOutput(
      JSON.stringify({ smartctl: { messages: [{ string: "Smartctl open device: /dev/sdb [SAT] failed: Permission denied" }] } }),
    );
    expect(smartctlOutcome(2, denied).kind).toBe("failed");
  });

  it("names the adapter in a plain sentence", () => {
    expect(ADAPTER_WITHOUT_PASS_THROUGH).toBe("This USB adapter doesn't pass SMART data through.");
  });
});
