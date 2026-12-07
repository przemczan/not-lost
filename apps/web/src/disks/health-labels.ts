import {
  HEALTH_HOT_CELSIUS,
  HEALTH_WORN_PERCENT,
  type DiskHealth,
  type HealthStatus,
  type SmartReport,
  type SmartSelfTest,
} from "@notlost/contracts";
import type { IconName } from "@notlost/design-system";
import type { BadgeTone } from "./disk-labels.ts";

export const healthLabels: Record<HealthStatus, string> = {
  good: "Healthy",
  warning: "Check soon",
  failing: "Replace soon",
  unknown: "Unknown",
};

export const healthTones: Record<HealthStatus, BadgeTone> = {
  good: "success",
  warning: "warning",
  failing: "danger",
  unknown: "neutral",
};

export const healthIcons: Record<HealthStatus, IconName> = {
  good: "circle-check",
  warning: "triangle-alert",
  failing: "circle-alert",
  unknown: "shield",
};

/** What each status means and what to do about it, in a sentence or two. */
export const healthMeanings: Record<HealthStatus, string> = {
  good: "The disk reports no problems. Nothing to do.",
  warning:
    "The disk reports something worth watching. Make sure what is on it also exists somewhere else, and look again after its next few wakes.",
  failing:
    "The disk reports problems that usually come before it fails. Copy anything that exists only on this disk and plan to replace it.",
  unknown: "NotLost couldn't read the disk's health, so it can't tell whether the disk is wearing out.",
};

/** The label of a disk's health, "Not read yet" before its first read. */
export function healthLabel(health: DiskHealth | null): string {
  return health === null ? "Not read yet" : healthLabels[health.status];
}

/** The text colour class of each tone, for an icon. */
export const toneTextClasses: Record<BadgeTone, string> = {
  neutral: "text-fg-2",
  success: "text-success-fg",
  warning: "text-warning-fg",
  danger: "text-danger-fg",
  info: "text-info-fg",
};

function plural(count: number, unit: string): string {
  return `${count.toLocaleString("en-GB")} ${count === 1 ? unit : `${unit}s`}`;
}

/** Power-on hours in plain words: "7 hours", "5 days", "4 months", "2 years 3 months". */
export function formatPowerOnHours(hours: number): string {
  const whole = Math.max(0, Math.floor(hours));
  if (whole < 24) return plural(whole, "hour");
  const days = Math.floor(whole / 24);
  if (days < 31) return plural(days, "day");
  const months = Math.floor((days * 12) / 365);
  if (months < 12) return plural(months, "month");
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest === 0 ? plural(years, "year") : `${plural(years, "year")} ${plural(rest, "month")}`;
}

const selfTestLabels: Record<SmartSelfTest["result"], string> = {
  passed: "Passed",
  failed: "Failed",
  "not-completed": "Not completed",
};

function formatSelfTest(test: SmartSelfTest, powerOnHours: number | null): string {
  const parts = [selfTestLabels[test.result], test.description].filter((part) => part !== "");
  const text = parts.length > 1 ? `${parts[0]} (${parts.slice(1).join(", ")})` : (parts[0] ?? "");
  if (test.atPowerOnHours === null || powerOnHours === null || powerOnHours < test.atPowerOnHours) return text;
  return `${text}, ${formatPowerOnHours(powerOnHours - test.atPowerOnHours)} ago`;
}

/** Reallocated, pending and uncorrectable sectors together; null when the report has none of them. */
export function badSectors(report: SmartReport): number | null {
  const counts = [report.reallocatedSectors, report.pendingSectors, report.offlineUncorrectable].filter((count) => count !== null);
  return counts.length === 0 ? null : counts.reduce((sum, count) => sum + count, 0);
}

export type HealthFactKey =
  | "temperature"
  | "powered-on"
  | "power-cycles"
  | "reallocated"
  | "pending"
  | "uncorrectable"
  | "bad-sectors"
  | "crc"
  | "self-test"
  | "life-used"
  | "spare-left"
  | "media-errors";

/** One key fact of a SMART report, as the health dialog and the disk page show it. */
export interface HealthFact {
  key: HealthFactKey;
  label: string;
  value: string;
  /** What it is and what a normal value looks like, in a line. */
  explanation: string;
  tone: BadgeTone;
}

const countTone = (count: number): BadgeTone => (count > 0 ? "warning" : "neutral");

/** Each fact of a report, or null when the report doesn't have it. */
const factsOf: Record<HealthFactKey, (report: SmartReport) => HealthFact | null> = {
  temperature: ({ temperatureCelsius: value }) =>
    value === null
      ? null
      : {
          key: "temperature",
          label: "Temperature",
          value: `${value} °C`,
          explanation: `How warm the disk is now. Under ${HEALTH_HOT_CELSIUS} °C is fine; hotter wears it out faster.`,
          tone: value >= HEALTH_HOT_CELSIUS ? "warning" : "neutral",
        },
  "powered-on": ({ powerOnHours: value }) =>
    value === null
      ? null
      : {
          key: "powered-on",
          label: "Powered on for",
          value: formatPowerOnHours(value),
          explanation: "How long the disk has been running in all, over its whole life.",
          tone: "neutral",
        },
  "power-cycles": ({ powerCycles: value }) =>
    value === null
      ? null
      : {
          key: "power-cycles",
          label: "Power cycles",
          value: value.toLocaleString("en-GB"),
          explanation: "How many times the disk has been switched on. A disk that sleeps between runs counts one per wake.",
          tone: "neutral",
        },
  reallocated: ({ reallocatedSectors: value }) =>
    value === null
      ? null
      : {
          key: "reallocated",
          label: "Reallocated sectors",
          value: value.toLocaleString("en-GB"),
          explanation:
            "Sectors the disk moved out of use because they went bad. 0 is normal; a growing number means the disk is wearing out.",
          tone: countTone(value),
        },
  pending: ({ pendingSectors: value }) =>
    value === null
      ? null
      : {
          key: "pending",
          label: "Pending sectors",
          value: value.toLocaleString("en-GB"),
          explanation: "Sectors the disk couldn't read and will move once they are written again. 0 is normal.",
          tone: countTone(value),
        },
  uncorrectable: ({ offlineUncorrectable: value }) =>
    value === null
      ? null
      : {
          key: "uncorrectable",
          label: "Uncorrectable sectors",
          value: value.toLocaleString("en-GB"),
          explanation: "Sectors whose data the disk couldn't read back at all. 0 is normal; any other number means data was lost.",
          tone: countTone(value),
        },
  "bad-sectors": (report) => {
    const value = badSectors(report);
    return value === null
      ? null
      : {
          key: "bad-sectors",
          label: "Bad sectors",
          value: value.toLocaleString("en-GB"),
          explanation: "Reallocated, pending and uncorrectable sectors together. 0 is normal.",
          tone: countTone(value),
        };
  },
  crc: ({ crcErrors: value }) =>
    value === null
      ? null
      : {
          key: "crc",
          label: "Connection errors",
          value: value.toLocaleString("en-GB"),
          explanation: "Data garbled between the disk and the computer. Usually a loose cable or a poor USB adapter, not the disk itself.",
          tone: "neutral",
        },
  "self-test": (report) =>
    report.lastSelfTest === null
      ? null
      : {
          key: "self-test",
          label: "Last self-test",
          value: formatSelfTest(report.lastSelfTest, report.powerOnHours),
          explanation: "The disk's own check of itself. A failed test means it found parts it can't read.",
          tone: report.lastSelfTest.result === "failed" ? "warning" : "neutral",
        },
  "life-used": ({ nvme }) =>
    nvme?.percentageUsed == null
      ? null
      : {
          key: "life-used",
          label: "Life used",
          value: `${nvme.percentageUsed} %`,
          explanation: "How much of the life the maker rates the disk for is used up. Plan to replace it near 100 %.",
          tone: nvme.percentageUsed >= 100 ? "danger" : nvme.percentageUsed >= HEALTH_WORN_PERCENT ? "warning" : "neutral",
        },
  "spare-left": ({ nvme }) =>
    nvme?.availableSparePercent == null
      ? null
      : {
          key: "spare-left",
          label: "Spare left",
          value: `${nvme.availableSparePercent} %`,
          explanation: "The reserve the disk uses to replace worn-out cells. It starts at 100 % and shrinks as the disk wears.",
          tone: nvme.availableSparePercent <= 10 ? "warning" : "neutral",
        },
  "media-errors": ({ nvme }) =>
    nvme?.mediaErrors == null
      ? null
      : {
          key: "media-errors",
          label: "Media errors",
          value: nvme.mediaErrors.toLocaleString("en-GB"),
          explanation: "Reads the disk couldn't recover. 0 is normal.",
          tone: countTone(nvme.mediaErrors),
        },
};

function pick(report: SmartReport, keys: readonly HealthFactKey[]): HealthFact[] {
  return keys.map((key) => factsOf[key](report)).filter((fact) => fact !== null);
}

/** The key facts of a report that it has, for the health dialog. */
export function healthFacts(report: SmartReport): HealthFact[] {
  return pick(report, [
    "temperature",
    "powered-on",
    "power-cycles",
    "reallocated",
    "pending",
    "uncorrectable",
    "crc",
    "self-test",
    "life-used",
    "spare-left",
    "media-errors",
  ]);
}

/** The few facts the disk page shows: temperature, powered on, and bad sectors (or, for NVMe, life used). */
export function shortHealthFacts(report: SmartReport): HealthFact[] {
  return pick(report, ["temperature", "powered-on", report.protocol === "nvme" ? "life-used" : "bad-sectors"]);
}
