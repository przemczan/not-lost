import { z } from "zod";
import { helperErrorCodeSchema, helperErrorReasonSchema } from "./errors.ts";
import { fileEntrySchema, fileHeaderSchema } from "./files.ts";
import { datasetPropertyNameSchema } from "./properties.ts";
import { rsyncEventSchema, rsyncRunResultSchema } from "./rsync.ts";

export const MAX_REQUEST_LINE_BYTES = 64 * 1024;
export const REQUEST_DEADLINE_MS = 5000;
export const MAX_OPEN_CONNECTIONS = 64;

/** The one line a client sends on a connection. `arguments` is checked per operation. */
export const helperRequestSchema = z.strictObject({
  operation: z.string(),
  arguments: z.record(z.string(), z.unknown()),
});

export type HelperRequest = z.infer<typeof helperRequestSchema>;

export const resultLineSchema = z.strictObject({ type: z.literal("result"), result: z.unknown() });
export const errorLineSchema = z.strictObject({
  type: z.literal("error"),
  code: helperErrorCodeSchema,
  message: z.string(),
  reason: helperErrorReasonSchema.optional(),
  /** The property a property operation refused, so the caller can show it on its field. */
  property: datasetPropertyNameSchema.optional(),
});
export const runLineSchema = z.strictObject({ type: z.literal("run"), handle: z.uuid() });
export const eventLineSchema = z.strictObject({ type: z.literal("event"), seq: z.number().int().positive(), event: rsyncEventSchema });
export const runEndLineSchema = z.strictObject({ type: z.literal("end"), result: rsyncRunResultSchema });
export const entriesLineSchema = z.strictObject({ type: z.literal("entries"), entries: z.array(fileEntrySchema) });
/**
 * `truncated` is true when the directory had more than the 50,000 entries the helper sends. `notInSnapshot` is true when
 * the view is a snapshot the dataset holding the path doesn't have (browse 0005): there are no entries then.
 */
export const entriesEndLineSchema = z.strictObject({ type: z.literal("end"), truncated: z.boolean(), notInSnapshot: z.boolean() });
export const fileLineSchema = z.strictObject({ type: z.literal("file"), ...fileHeaderSchema.shape });

export const replyLineSchema = z.union([
  resultLineSchema,
  errorLineSchema,
  runLineSchema,
  eventLineSchema,
  runEndLineSchema,
  entriesLineSchema,
  entriesEndLineSchema,
  fileLineSchema,
]);

export type ResultLine = z.infer<typeof resultLineSchema>;
export type ErrorLine = z.infer<typeof errorLineSchema>;
export type RunLine = z.infer<typeof runLineSchema>;
export type EventLine = z.infer<typeof eventLineSchema>;
export type RunEndLine = z.infer<typeof runEndLineSchema>;
export type EntriesLine = z.infer<typeof entriesLineSchema>;
export type EntriesEndLine = z.infer<typeof entriesEndLineSchema>;
export type FileLine = z.infer<typeof fileLineSchema>;
export type ReplyLine = z.infer<typeof replyLineSchema>;
