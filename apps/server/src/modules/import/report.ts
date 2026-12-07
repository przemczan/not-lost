import { describeSchedule } from "@notlost/contracts";
import type { DeviceReport, ImportReport } from "./import.ts";
import type { JobImport } from "./jobs.ts";

const section = (title: string, lines: readonly string[]): string[] => [title, ...(lines.length === 0 ? ["  None."] : lines), ""];

function importedJob(job: JobImport): string | undefined {
  if (job.status === "not-imported") return undefined;
  const state = job.status === "imported" ? "imported" : "already imported";
  const disabled = job.enabled ? "" : ", disabled";
  return `    Job ${job.name}: ${state}${disabled}, schedule ${describeSchedule(job.schedule)}`;
}

function importedLines({ device, disk, jobs }: DeviceReport): string[] {
  if (!disk.ok) return [];
  const how = disk.added ? "added" : `already added as ${disk.label}`;
  return [`  Disk ${device.label} (${device.id}, pool ${disk.poolName}): ${how}`, ...jobs.flatMap((job) => importedJob(job) ?? [])];
}

function notImportedLines({ device, disk, jobs, taskIds }: DeviceReport): string[] {
  if (!disk.ok) {
    const tasks = taskIds.length === 0 ? "" : ` Its sync tasks weren't imported: ${taskIds.join(", ")}.`;
    return [`  Disk ${device.label} (${device.id}, pool ${device.pool}): ${disk.reason}${tasks}`];
  }
  return jobs.flatMap((job) => (job.status === "not-imported" ? [`  Job ${job.name} on ${disk.label}: ${job.reason}`] : []));
}

/** The import's outcome for the terminal; it names jobs, disks and paths, never a password. */
export function formatReport(report: ImportReport): string {
  const notImported = [
    ...report.devices.flatMap(notImportedLines),
    ...report.orphanTasks.map((id) => `  Sync task ${id}: its device_id isn't one of the devices in config.json.`),
  ];
  return [
    ...section("Imported", report.devices.flatMap(importedLines)),
    ...section("Not imported", notImported),
    ...section(
      "To set up by hand",
      report.byHand.map((line) => `  - ${line}`),
    ),
    "Next steps",
    "  - Delete the plaintext passwords from nas-sync's config.json: the imported jobs keep theirs encrypted.",
    "  - Remove the crontab lines tagged # nas-sync-device:<id>. Until then nas-sync and NotLost may both copy the same shares.",
    "",
  ].join("\n");
}
