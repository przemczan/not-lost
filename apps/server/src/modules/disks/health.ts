import {
  HEALTH_HOT_CELSIUS,
  HEALTH_WORN_PERCENT,
  smartReportSchema,
  type DiskHealth,
  type HealthReason,
  type HealthStatus,
  type SmartReport,
} from "@notlost/contracts";
import type { StoredHealth } from "@notlost/core";

const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/** The reasons that make a disk `failing` ("Replace soon"). */
function failingReasons(report: SmartReport): HealthReason[] {
  const reasons: HealthReason[] = [];
  if (report.passed === false) reasons.push({ code: "smart-failed", message: "The disk's own check says it is failing." });
  const failing = report.attributes.filter((attribute) => attribute.failing === "now");
  if (failing.length > 0) {
    const names = failing.map((attribute) => attribute.name.replaceAll("_", " ")).join(", ");
    reasons.push({ code: "attribute-failing", message: `The disk reports a failing part of itself: ${names}.` });
  }
  if (report.nvme !== null && report.nvme.criticalWarning !== 0) {
    reasons.push({ code: "nvme-critical-warning", message: "The disk warns that it is in trouble." });
  }
  return reasons;
}

/** The reasons that make a disk `warning` ("Check soon"). */
function warningReasons(report: SmartReport): HealthReason[] {
  const reasons: HealthReason[] = [];
  const { reallocatedSectors, pendingSectors, offlineUncorrectable, temperatureCelsius, lastSelfTest, nvme } = report;
  if (reallocatedSectors !== null && reallocatedSectors > 0) {
    const sectors = plural(reallocatedSectors, "sector", "sectors");
    reasons.push({
      code: "reallocated-sectors",
      message: `${sectors} went bad and ${reallocatedSectors === 1 ? "was" : "were"} moved out of use.`,
    });
  }
  if (pendingSectors !== null && pendingSectors > 0) {
    const sectors = plural(pendingSectors, "sector", "sectors");
    reasons.push({ code: "pending-sectors", message: `${sectors} could not be read and may be going bad.` });
  }
  if (offlineUncorrectable !== null && offlineUncorrectable > 0) {
    const sectors = plural(offlineUncorrectable, "sector", "sectors");
    reasons.push({ code: "uncorrectable-sectors", message: `${sectors} could not be read back at all.` });
  }
  if (lastSelfTest?.result === "failed") reasons.push({ code: "self-test-failed", message: "The last self-test found errors." });
  if (temperatureCelsius !== null && temperatureCelsius >= HEALTH_HOT_CELSIUS) {
    reasons.push({
      code: "hot",
      message: `The disk is at ${temperatureCelsius} °C; ${HEALTH_HOT_CELSIUS} °C or more wears it faster.`,
    });
  }
  const used = nvme?.percentageUsed ?? null;
  if (used !== null && used >= HEALTH_WORN_PERCENT) {
    reasons.push({ code: "worn", message: `The disk has used ${used}% of its rated life.` });
  }
  return reasons;
}

/**
 * A disk's health from its last saved SMART read (devices 0005): `failing` when the disk says it is failing, `warning`
 * when it shows wear or heat, `good` otherwise, and `unknown` when the read gave no report or the saved one no longer
 * reads as a report. Every reason found is listed, the failing ones first.
 */
export function deriveHealth(stored: StoredHealth): DiskHealth {
  const { readAt } = stored;
  if (stored.report === null || stored.report === undefined) {
    const unavailableReason = stored.unavailableReason ?? "The disk gave no health report.";
    return { status: "unknown", reasons: [], readAt, unavailableReason, report: null };
  }
  const parsed = smartReportSchema.safeParse(stored.report);
  if (!parsed.success) {
    return { status: "unknown", reasons: [], readAt, unavailableReason: "The saved health report could not be read.", report: null };
  }
  const report = parsed.data;
  const failing = failingReasons(report);
  const warning = warningReasons(report);
  const status: HealthStatus = failing.length > 0 ? "failing" : warning.length > 0 ? "warning" : "good";
  return { status, reasons: [...failing, ...warning], readAt, unavailableReason: null, report };
}
