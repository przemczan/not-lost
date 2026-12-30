import { jobFieldSchema, type JobField, type Schedule } from "@notlost/contracts";
import { SyncError, type JobService } from "../sync/index.ts";
import type { ImportedDisk } from "./disks.ts";
import type { NasSyncTask } from "./input.ts";

export type JobImport =
  | {
      readonly status: "imported" | "already-imported";
      readonly name: string;
      readonly enabled: boolean;
      readonly schedule: Schedule | null;
    }
  | { readonly status: "not-imported"; readonly name: string; readonly reason: string };

/** The nas-sync task field each job field comes from, so a refusal names what to fix in config.json. */
const taskFieldOf: Record<JobField, string> = {
  name: "id",
  address: "source",
  sourceSubpath: "source",
  username: "username",
  password: "password",
  poolId: "device_id",
  destinationPath: "destination",
  mirror: "mirror",
  automaticSnapshots: "automatic snapshots",
  excludes: "excludes",
  enabled: "enabled",
  schedule: "schedule",
  "schedule.time": "schedule",
  "schedule.weekdays": "schedule",
  "schedule.day": "schedule",
};

const parts = (path: string): string[] => path.split("/").filter((part) => part !== "");

/** `//host/share/rest` as the share's address and the folder in it. */
export function splitSource(source: string): { readonly address: string; readonly sourceSubpath: string } | undefined {
  if (!source.startsWith("//")) return undefined;
  const [host, share, ...rest] = parts(source);
  if (host === undefined || share === undefined) return undefined;
  return { address: `//${host}/${share}`, sourceSubpath: rest.join("/") };
}

/** nas-sync's absolute destination as a folder in the pool, or undefined when it isn't inside the pool's root. */
export function destinationInPool(destination: string, poolRoot: string): string | undefined {
  if (!destination.startsWith("/")) return undefined;
  const root = parts(poolRoot);
  const path = parts(destination);
  if (path.length <= root.length || !root.every((part, index) => part === path[index])) return undefined;
  return path.slice(root.length).join("/");
}

function refusal(error: unknown): string {
  if (!(error instanceof SyncError)) return error instanceof Error ? error.message : String(error);
  const [entry] = Object.entries(error.fields ?? {});
  const field = jobFieldSchema.safeParse(entry?.[0]);
  // The messages are the form's own and never quote a password.
  return entry === undefined || !field.success ? error.message : `${taskFieldOf[field.data]}: ${entry[1]}`;
}

/** One job per nas-sync task of the device, on its Disk's Pool, mirror on and no excludes, as nas-sync always deleted (sync 0004, 0007). */
export async function importJob(jobs: JobService, disk: ImportedDisk, task: NasSyncTask, schedule: Schedule | null): Promise<JobImport> {
  const name = task.id;
  const source = splitSource(task.source);
  if (source === undefined) return { status: "not-imported", name, reason: "source: write it as //host/share or //host/share/folder." };
  const destinationPath = destinationInPool(task.destination, disk.poolRoot);
  if (destinationPath === undefined) {
    return { status: "not-imported", name, reason: `destination: it isn't a folder inside the pool's root, ${disk.poolRoot}.` };
  }

  const existing = jobs.list({ poolId: disk.poolId }).find((job) => job.name === name && job.destinationPath === destinationPath);
  if (existing !== undefined) return { status: "already-imported", name, enabled: existing.enabled, schedule: existing.schedule };

  try {
    const job = await jobs.create({
      name,
      ...source,
      username: task.username,
      password: task.password,
      poolId: disk.poolId,
      destinationPath,
      mirror: true,
      automaticSnapshots: true,
      excludes: [],
      enabled: task.enabled,
      schedule,
    });
    return { status: "imported", name, enabled: job.enabled, schedule: job.schedule };
  } catch (error) {
    return { status: "not-imported", name, reason: refusal(error) };
  }
}
