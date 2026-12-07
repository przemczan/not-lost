import type { Readable, Writable } from "node:stream";
import { openDatabase } from "@notlost/core";
import type { FastifyBaseLogger } from "fastify";
import { readAllCapped } from "../../cli-input.ts";
import type { Clock } from "../../clock.ts";
import { HelperUnavailable, type HelperClient } from "../../helper/index.ts";
import { migrateWithBackup } from "../../migrations.ts";
import { AuditLog } from "../audit/audit-log.ts";
import { createDiskDevices } from "../disks/index.ts";
import { createJobService, createScheduleService, hostTimeZone } from "../sync/index.ts";
import { importNasSync } from "./import.ts";
import { parseImportInput } from "./input.ts";
import { formatReport } from "./report.ts";

export { cronToSchedule, type CronConversion } from "./cron.ts";
export { nasSyncConfigSchema, CRONTAB_MARKER } from "./input.ts";

/** Its own cap: config.json and a few crontab lines are a few KiB. */
export const MAX_IMPORT_INPUT_BYTES = 1024 * 1024;

export interface NasSyncImportOptions {
  readonly databasePath: string;
  readonly helper: HelperClient;
  readonly clock: Clock;
  /** config.json, a `#notlost-crontab` line, then the tagged crontab lines. */
  readonly input: Readable;
  /** The report, and why nothing was imported when that is so. */
  readonly output: Writable;
}

const noop = (): void => undefined;

/** The command writes its own report; audit entries still go to the database. */
const silentLogger: FastifyBaseLogger = {
  level: "silent",
  fatal: noop,
  error: noop,
  warn: noop,
  info: noop,
  debug: noop,
  trace: noop,
  silent: noop,
  child: () => silentLogger,
};

/** Why the import can't start, before anything is written; null when it can. */
async function keyProblem(helper: HelperClient): Promise<string | null> {
  try {
    const status = await helper.call("helper.status", {});
    return status.keyPresent ? null : "The key that protects saved passwords isn't on this machine, so no password could be saved.";
  } catch (error) {
    if (error instanceof HelperUnavailable) return "The helper can't be reached.";
    throw error;
  }
}

/**
 * The `import-nas-sync` command (sync 0007): reads nas-sync's config.json and its tagged crontab lines from the input,
 * adds the attached disks and their jobs, and writes a report. Returns 0 when the import ran, 1 when it couldn't start.
 */
export async function runNasSyncImport(options: NasSyncImportOptions): Promise<number> {
  const { databasePath, helper, clock, output } = options;
  const refuse = (lines: readonly string[]): number => {
    output.write([...lines, "Nothing was imported.", ""].join("\n"));
    return 1;
  };

  const bytes = await readAllCapped(options.input, MAX_IMPORT_INPUT_BYTES);
  if (bytes === null) return refuse(["The input is larger than 1 MiB."]);
  const parsed = parseImportInput(bytes.toString("utf8"));
  if (!parsed.ok) return refuse(["config.json can't be imported:", ...parsed.errors.map((error) => `  ${error}`)]);
  const problem = await keyProblem(helper);
  if (problem !== null) return refuse([problem]);

  const database = openDatabase(databasePath);
  try {
    migrateWithBackup(database, databasePath, clock);
    const audit = new AuditLog(database, clock, silentLogger);
    // No HTTP and no scheduler: the server's scheduler picks the new schedules up at its next check.
    const disks = createDiskDevices({ database, helper, audit, clock });
    try {
      await disks.ready;
      const schedules = createScheduleService({ database, clock, timeZone: hostTimeZone() });
      const jobs = createJobService({ database, clock, audit, helper, schedules });
      const report = await importNasSync({ disks, jobs, helper }, parsed.input);
      output.write(formatReport(report));
      return 0;
    } finally {
      disks.close();
    }
  } finally {
    database.sqlite.close();
  }
}
