import type { Schedule } from "@notlost/contracts";
import type { HelperClient } from "../../helper/index.ts";
import type { DiskDevices } from "../disks/index.ts";
import type { JobService } from "../sync/index.ts";
import { cronToSchedule } from "./cron.ts";
import { importDisk, type DiskImport } from "./disks.ts";
import type { ImportInput, NasSyncDevice } from "./input.ts";
import { importJob, type JobImport } from "./jobs.ts";
import { rsyncOptionsOutsideBase, taggedDevice, takesSnapshot } from "./legacy.ts";

export interface DeviceReport {
  readonly device: NasSyncDevice;
  readonly disk: DiskImport;
  /** Empty when the disk wasn't imported. */
  readonly jobs: readonly JobImport[];
  /** The ids of its sync tasks, listed as not imported when the disk wasn't. */
  readonly taskIds: readonly string[];
}

export interface ImportReport {
  readonly devices: readonly DeviceReport[];
  /** Sync tasks whose `device_id` no device has. */
  readonly orphanTasks: readonly string[];
  /** What the import doesn't carry over, one sentence each. */
  readonly byHand: readonly string[];
}

export interface ImportDeps {
  readonly disks: DiskDevices;
  readonly jobs: JobService;
  readonly helper: HelperClient;
}

interface DeviceSchedule {
  readonly schedule: Schedule | null;
  readonly byHand: readonly string[];
}

/** The schedule the device's single tagged crontab line converts to; anything else goes to the report (sync 0007). */
function deviceSchedule(device: NasSyncDevice, disk: DiskImport, lines: readonly string[]): DeviceSchedule {
  const byHand = lines.filter(takesSnapshot).map((line) => `${device.id} took a snapshot after each scheduled run (--snapshot): ${line}`);
  if (!disk.ok) {
    return {
      schedule: null,
      byHand: [...byHand, ...lines.map((line) => `${device.id}'s disk wasn't imported, so this line wasn't: ${line}`)],
    };
  }
  const [line] = lines;
  if (line === undefined) return { schedule: null, byHand };
  if (lines.length > 1) {
    return {
      schedule: null,
      byHand: [...byHand, ...lines.map((each) => `${device.id} has more than one crontab line, so its jobs got none: ${each}`)],
    };
  }
  const converted = cronToSchedule(line);
  if (converted.ok) return { schedule: converted.schedule, byHand };
  return { schedule: null, byHand: [...byHand, `${converted.reason} Set a schedule on ${disk.label}'s jobs by hand: ${line}`] };
}

function cronLinesByDevice(input: ImportInput): { readonly byDevice: Map<string, string[]>; readonly byHand: string[] } {
  const known = new Set(input.config.devices.map((device) => device.id));
  const byDevice = new Map<string, string[]>();
  const byHand: string[] = [];
  for (const line of input.cronLines) {
    const id = taggedDevice(line);
    if (id === undefined) byHand.push(`A crontab line without a nas-sync-device tag was left as it is: ${line}`);
    else if (!known.has(id)) byHand.push(`A crontab line names device ${id}, which config.json doesn't have: ${line}`);
    else byDevice.set(id, [...(byDevice.get(id) ?? []), line]);
  }
  return { byDevice, byHand };
}

/** Imports the disks one after the other, then each disk's jobs; nothing in config.json or the crontab changes. */
export async function importNasSync(deps: ImportDeps, input: ImportInput): Promise<ImportReport> {
  const { config } = input;
  const cron = cronLinesByDevice(input);
  const byHand = [...cron.byHand];
  const devices: DeviceReport[] = [];
  for (const device of config.devices) {
    const tasks = config.sync_tasks.filter((task) => task.device_id === device.id);
    const disk = await importDisk(deps, device);
    const schedule = deviceSchedule(device, disk, cron.byDevice.get(device.id) ?? []);
    byHand.push(...schedule.byHand);
    const jobs: JobImport[] = [];
    if (disk.ok) for (const task of tasks) jobs.push(await importJob(deps.jobs, disk, task, schedule.schedule));
    devices.push({ device, disk, jobs, taskIds: tasks.map((task) => task.id) });
  }

  const outside = rsyncOptionsOutsideBase(config.rsync_options);
  if (outside.length > 0)
    byHand.push(`These rsync options weren't carried over, as NotLost's rsync options are fixed: ${outside.join(" ")}`);
  const deviceIds = new Set(config.devices.map((device) => device.id));
  const orphanTasks = config.sync_tasks.filter((task) => !deviceIds.has(task.device_id)).map((task) => task.id);
  return { devices, orphanTasks, byHand };
}
