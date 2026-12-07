import { syncErrorBodySchema, type JobField, type SyncErrorBody } from "@notlost/contracts";
import { ApiError } from "../fetch-json.ts";

export { errorMessage } from "../disks/index.ts";

/** The body of a refusal on the sync routes, with its `fields` and `runId`; undefined for any other failure. */
export function syncErrorOf(error: unknown): SyncErrorBody | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const parsed = syncErrorBodySchema.safeParse(error.payload);
  return parsed.success ? parsed.data : undefined;
}

/** Where a refusal without `fields` belongs on the job form. */
const fieldOfCode: Partial<Record<string, JobField>> = {
  "name-in-use": "name",
  "destination-overlaps": "destinationPath",
  "password-required": "password",
};

/** The per-field messages of a refused job write: its `fields`, or its message under the field its code names. */
export function jobFieldErrors(error: unknown): Partial<Record<JobField, string>> {
  const body = syncErrorOf(error);
  if (body === undefined) return {};
  if (body.fields !== undefined && Object.keys(body.fields).length > 0) return body.fields;
  const field = fieldOfCode[body.code];
  return field === undefined ? {} : { [field]: body.message };
}
