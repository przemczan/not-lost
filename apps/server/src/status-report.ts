// `status`: what the database says, for a terminal. It only reads: no migration, no scheduler, no helper, so it
// is safe while the service runs. Disk presence is the service's to poll; this shows what the database recorded.
import { existsSync } from "node:fs";
import { describeSchedule } from "@notlost/contracts";
import { listDisks, listRunsWithStatus, listSyncJobs, openDatabase, type Database, type DiskRow, type SyncRunRow } from "@notlost/core";
import { systemClock, type Clock } from "./clock.ts";
import { hasPendingMigrations } from "./migrations.ts";
import { createScheduleService, hostTimeZone, readSchedule } from "./modules/sync/index.ts";

export interface StatusOptions {
  readonly clock?: Clock;
  /** The IANA time zone schedules use. Default: the host's. */
  readonly timeZone?: string;
}

const UPCOMING_LIMIT = 5;

/** `2026-03-11 02:00` in the given zone. */
function localTime(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone, dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}

function section(title: string, lines: readonly string[], empty: string): string {
  return [title, ...(lines.length === 0 ? [`  ${empty}`] : lines.map((line) => `  ${line}`))].join("\n");
}

function diskLine(disk: DiskRow): string {
  const notes = [
    `pool ${disk.poolName ?? "-"}`,
    disk.sleepWhenIdle ? "sleeps when idle" : "stays awake",
    disk.problemCode === null ? null : `problem: ${disk.problemMessage ?? disk.problemCode}`,
  ];
  return `${disk.label}: ${notes.filter((note) => note !== null).join(", ")}`;
}

function runLine(run: SyncRunRow, timeZone: string): string {
  const progress = run.progressPercent === null ? "" : `, ${Math.round(run.progressPercent)}%`;
  const since = run.startedAt === null ? `queued ${localTime(run.queuedAt, timeZone)}` : `started ${localTime(run.startedAt, timeZone)}`;
  const state = run.status === "running" ? `running (${run.step ?? "starting"}${progress})` : "queued";
  return `${run.jobName} on ${run.diskLabel}: ${state}, ${run.trigger}${run.dryRun ? " dry run" : ""}, ${since}`;
}

/** The report's text. */
export function statusReport(database: Database, clock: Clock, timeZone: string): string {
  const db = database.db;
  const disks = listDisks(db);
  const diskLabels = new Map(disks.map((disk) => [disk.id, disk.label]));
  const jobs = listSyncJobs(db).map(
    ({ job, diskLabel }) =>
      `${job.name} -> ${diskLabel}: ${describeSchedule(readSchedule(job.schedule))}${job.enabled ? "" : " (disabled)"}`,
  );
  const runs = listRunsWithStatus(db, ["running", "queued"]).map((run) => runLine(run, timeZone));
  const upcoming = createScheduleService({ database, clock, timeZone })
    .upcoming({ limit: UPCOMING_LIMIT })
    .map((run) => `${localTime(run.at, timeZone)}  ${run.jobName} -> ${diskLabels.get(run.diskId) ?? run.diskId}`);
  return [
    `Time zone: ${timeZone} (now ${localTime(clock().toISOString(), timeZone)})`,
    section(`Disks (${disks.length})`, disks.map(diskLine), "none"),
    section(`Jobs (${jobs.length})`, jobs, "none"),
    section("Active runs", runs, "none"),
    section(`Next ${UPCOMING_LIMIT} scheduled runs`, upcoming, "none"),
  ].join("\n\n");
}

/** Writes the report; says so instead when there is no database yet or the service hasn't migrated it. */
export function writeStatus(databasePath: string, output: NodeJS.WritableStream, options: StatusOptions = {}): void {
  if (!existsSync(databasePath)) {
    output.write(`There is no database at ${databasePath} yet: the service creates it when it first starts.\n`);
    return;
  }
  const database = openDatabase(databasePath, { readonly: true });
  try {
    if (hasPendingMigrations(database)) {
      output.write(`The database at ${databasePath} is waiting for an update the service applies when it starts.\n`);
      return;
    }
    output.write(`${statusReport(database, options.clock ?? systemClock, options.timeZone ?? hostTimeZone())}\n`);
  } finally {
    database.sqlite.close();
  }
}
