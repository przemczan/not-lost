import type {
  SmartAttribute,
  SmartAttributeFailing,
  SmartNvmeHealth,
  SmartReport,
  SmartSelfTest,
  SmartSelfTestResult,
} from "../../ports/smart.ts";

/** What one `smartctl --json` run printed, read defensively: smartctl leaves out whatever the disk or bridge doesn't give. */
export interface SmartctlOutput {
  /** `device.protocol` as printed, such as `ATA`, `NVMe` or `SCSI`; null when smartctl could not open the device. */
  readonly protocol: string | null;
  /** `smart_support.available` and `.enabled`; null when not printed. */
  readonly smartAvailable: boolean | null;
  readonly smartEnabled: boolean | null;
  /** The text of `smartctl.messages`, in order. */
  readonly messages: readonly string[];
  /** Null when the output holds no SMART data at all. */
  readonly report: SmartReport | null;
}

/**
 * smartctl's exit status is a bit mask. Bit 0 is a command line that did not parse; bit 1 a device that could not be
 * opened or did not answer IDENTIFY (with `-d sat`, usually a bridge without pass-through). Bits 2 to 7 describe the
 * disk (a command it refused, failing, attributes at threshold, error and self-test log entries): the JSON still holds
 * the report.
 */
export const SMARTCTL_COMMAND_LINE_BIT = 1;
export const SMARTCTL_DEVICE_OPEN_BIT = 2;

export const ADAPTER_WITHOUT_PASS_THROUGH = "This USB adapter doesn't pass SMART data through.";
export const DISK_WITHOUT_SMART = "The disk doesn't support SMART.";
export const SMART_TURNED_OFF = "SMART is turned off on the disk.";

/** How one run ended: the adapter tries `-d sat` first and the default detection once more on `no-pass-through`. */
export type SmartctlOutcome =
  | { readonly kind: "report"; readonly report: SmartReport }
  | { readonly kind: "no-pass-through" }
  | { readonly kind: "unavailable"; readonly reason: string }
  | { readonly kind: "failed"; readonly detail: string };

type JsonObject = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value at `path` below `value`, or undefined when any step is missing or not an object. */
function at(value: unknown, ...path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isObject(current)) return undefined;
    current = current[key];
  }
  return current;
}

function numberAt(value: unknown, ...path: readonly string[]): number | null {
  const found = at(value, ...path);
  return typeof found === "number" && Number.isFinite(found) ? found : null;
}

function integerAt(value: unknown, ...path: readonly string[]): number | null {
  const found = numberAt(value, ...path);
  return found !== null && Number.isInteger(found) ? found : null;
}

function stringAt(value: unknown, ...path: readonly string[]): string | null {
  const found = at(value, ...path);
  if (typeof found !== "string") return null;
  const trimmed = found.trim();
  return trimmed === "" ? null : trimmed;
}

function booleanAt(value: unknown, ...path: readonly string[]): boolean | null {
  const found = at(value, ...path);
  return typeof found === "boolean" ? found : null;
}

function arrayAt(value: unknown, ...path: readonly string[]): readonly unknown[] {
  const found = at(value, ...path);
  return Array.isArray(found) ? found : [];
}

function parseFailing(text: unknown): SmartAttributeFailing | null {
  return text === "now" || text === "past" ? text : null;
}

function parseAttribute(row: unknown): SmartAttribute | null {
  const id = integerAt(row, "id");
  const value = integerAt(row, "value");
  if (id === null || value === null) return null;
  const rawValue = numberAt(row, "raw", "value");
  return {
    id,
    name: stringAt(row, "name") ?? `Attribute ${id}`,
    value,
    worst: integerAt(row, "worst") ?? value,
    threshold: integerAt(row, "thresh") ?? 0,
    raw: stringAt(row, "raw", "string") ?? (rawValue === null ? "" : String(rawValue)),
    prefailure: booleanAt(row, "flags", "prefailure") ?? false,
    failing: parseFailing(at(row, "when_failed")),
  };
}

function rawCount(rows: readonly unknown[], id: number): number | null {
  const row = rows.find((candidate) => integerAt(candidate, "id") === id);
  return row === undefined ? null : numberAt(row, "raw", "value");
}

/** The leading number of an attribute's raw text, such as 34 of `34 (Min/Max 20/41)`: its raw value packs more. */
function rawLeadingNumber(rows: readonly unknown[], id: number): number | null {
  const row = rows.find((candidate) => integerAt(candidate, "id") === id);
  const match = /^\d+/.exec(stringAt(row, "raw", "string") ?? "");
  return match === null ? null : Number(match[0]);
}

function parseAtaSelfTest(json: unknown): SmartSelfTest | null {
  const newest = [
    ...arrayAt(json, "ata_smart_self_test_log", "standard", "table"),
    ...arrayAt(json, "ata_smart_self_test_log", "extended", "table"),
  ][0];
  if (newest === undefined) return null;
  // smartctl prints `passed` only for a test that ran to its end, true or false: an aborted, interrupted or running one has none.
  const passed = booleanAt(newest, "status", "passed");
  const result: SmartSelfTestResult = passed === null ? "not-completed" : passed ? "passed" : "failed";
  return {
    result,
    description: stringAt(newest, "status", "string") ?? "",
    atPowerOnHours: numberAt(newest, "lifetime_hours"),
  };
}

/** NVMe self-test results 0 (no error) and 5 to 7 (a fatal error, a failed segment) are a test that ran; the rest were aborted. */
function nvmeSelfTestResult(value: number | null): SmartSelfTestResult {
  if (value === 0) return "passed";
  if (value !== null && value >= 5 && value <= 7) return "failed";
  return "not-completed";
}

function parseNvmeSelfTest(json: unknown): SmartSelfTest | null {
  const newest = arrayAt(json, "nvme_self_test_log", "table")[0];
  if (newest === undefined) return null;
  return {
    result: nvmeSelfTestResult(integerAt(newest, "self_test_result", "value")),
    description: stringAt(newest, "self_test_result", "string") ?? "",
    atPowerOnHours: numberAt(newest, "power_on_hours"),
  };
}

function parseNvmeHealth(log: unknown): SmartNvmeHealth {
  const criticalWarning = integerAt(log, "critical_warning");
  return {
    criticalWarning: criticalWarning !== null && criticalWarning >= 0 ? criticalWarning : 0,
    percentageUsed: numberAt(log, "percentage_used"),
    availableSparePercent: numberAt(log, "available_spare"),
    mediaErrors: numberAt(log, "media_errors"),
  };
}

function parseReport(json: unknown, protocol: string | null): SmartReport | null {
  const passed = booleanAt(json, "smart_status", "passed");
  const identity = {
    passed,
    model: stringAt(json, "model_name"),
    serial: stringAt(json, "serial_number"),
    firmware: stringAt(json, "firmware_version"),
  };

  if (protocol === "NVMe") {
    const log = at(json, "nvme_smart_health_information_log");
    if (!isObject(log) && passed === null) return null;
    return {
      protocol: "nvme",
      ...identity,
      capacityBytes: numberAt(json, "user_capacity", "bytes") ?? numberAt(json, "nvme_total_capacity"),
      temperatureCelsius: numberAt(json, "temperature", "current") ?? numberAt(log, "temperature"),
      powerOnHours: numberAt(json, "power_on_time", "hours") ?? numberAt(log, "power_on_hours"),
      powerCycles: numberAt(json, "power_cycle_count") ?? numberAt(log, "power_cycles"),
      reallocatedSectors: null,
      pendingSectors: null,
      offlineUncorrectable: null,
      crcErrors: null,
      lastSelfTest: parseNvmeSelfTest(json),
      attributes: [],
      nvme: isObject(log) ? parseNvmeHealth(log) : null,
    };
  }

  if (protocol !== "ATA") return null;
  const rows = arrayAt(json, "ata_smart_attributes", "table");
  const attributes = rows.flatMap((row) => parseAttribute(row) ?? []);
  if (attributes.length === 0 && passed === null) return null;
  return {
    protocol: "ata",
    ...identity,
    capacityBytes: numberAt(json, "user_capacity", "bytes"),
    temperatureCelsius: numberAt(json, "temperature", "current") ?? rawLeadingNumber(rows, 194) ?? rawLeadingNumber(rows, 190),
    powerOnHours: numberAt(json, "power_on_time", "hours"),
    powerCycles: numberAt(json, "power_cycle_count"),
    reallocatedSectors: rawCount(rows, 5),
    pendingSectors: rawCount(rows, 197),
    offlineUncorrectable: rawCount(rows, 198),
    crcErrors: rawCount(rows, 199),
    lastSelfTest: parseAtaSelfTest(json),
    attributes,
    nvme: null,
  };
}

/** Parses what `smartctl --json` printed; null when it is not a JSON object, such as a smartctl too old for `--json`. */
export function parseSmartctlOutput(stdout: string): SmartctlOutput | null {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!isObject(json)) return null;
  const protocol = stringAt(json, "device", "protocol");
  return {
    protocol,
    smartAvailable: booleanAt(json, "smart_support", "available"),
    smartEnabled: booleanAt(json, "smart_support", "enabled"),
    messages: arrayAt(json, "smartctl", "messages").flatMap((message) => stringAt(message, "string") ?? []),
    report: parseReport(json, protocol),
  };
}

// A device node smartctl could not open at all: not a SMART answer but a missing disk or a missing permission.
const OPEN_REFUSED = /permission denied|operation not permitted|no such device|no such file or directory/i;
const UNKNOWN_USB_BRIDGE = /unknown usb bridge/i;

/** Decides what one run means from its exit status and output. */
export function smartctlOutcome(exitCode: number, output: SmartctlOutput | null): SmartctlOutcome {
  if (output === null) return { kind: "failed", detail: "smartctl printed no JSON." };
  if (output.report !== null) return { kind: "report", report: output.report };
  const detail = output.messages.join(" ");
  if (output.messages.some((message) => OPEN_REFUSED.test(message))) return { kind: "failed", detail };
  if (output.messages.some((message) => UNKNOWN_USB_BRIDGE.test(message))) return { kind: "no-pass-through" };
  if ((exitCode & SMARTCTL_COMMAND_LINE_BIT) !== 0) return { kind: "failed", detail };
  // The disk answered IDENTIFY over ATA, so the bridge passes commands through and the disk itself has no SMART.
  if ((exitCode & SMARTCTL_DEVICE_OPEN_BIT) === 0 && output.protocol === "ATA") {
    if (output.smartAvailable === false) return { kind: "unavailable", reason: DISK_WITHOUT_SMART };
    if (output.smartEnabled === false) return { kind: "unavailable", reason: SMART_TURNED_OFF };
  }
  return { kind: "no-pass-through" };
}
