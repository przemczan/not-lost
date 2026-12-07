import { z } from "zod";
import { helperErrorSchema } from "./errors.ts";

export const rsyncEventSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("progress"),
    bytes: z.number(),
    percent: z.number(),
    bytesPerSecond: z.number(),
  }),
  z.strictObject({
    type: z.literal("log"),
    kind: z.enum(["copied", "deleted", "error"]),
    text: z.string(),
  }),
]);

export type RsyncEventBody = z.infer<typeof rsyncEventSchema>;

export const rsyncStatsSchema = z.strictObject({
  filesTransferred: z.number(),
  bytesTransferred: z.number(),
  filesDeleted: z.number(),
});

/** How a run ended. `failure` is set when rsync could not run at all, such as a missing binary. */
export const rsyncRunResultSchema = z.strictObject({
  exitCode: z.number().int().nullable(),
  cancelled: z.boolean(),
  stats: rsyncStatsSchema.nullable(),
  failure: helperErrorSchema.nullable(),
});

export type RsyncRunResult = z.infer<typeof rsyncRunResultSchema>;

export const rsyncRunSummarySchema = z.strictObject({
  handle: z.uuid(),
  pool: z.string(),
  destinationPath: z.string(),
  dryRun: z.boolean(),
  state: z.enum(["running", "finished"]),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().nullable(),
  /** The `seq` of the newest buffered event, 0 before the first. */
  lastSeq: z.number().int().nonnegative(),
  result: rsyncRunResultSchema.nullable(),
});

export type RsyncRunSummary = z.infer<typeof rsyncRunSummarySchema>;
