import { z } from "zod";

/** The line the `notlost` command puts between config.json and the tagged crontab lines; JSON can't hold such a line. */
export const CRONTAB_MARKER = "#notlost-crontab";

/** nas-sync writes ids as strings; a hand-edited file may hold numbers. */
const idSchema = z.union([z.string().min(1), z.number().int()]).transform(String);

/** What the import reads of nas-sync's config.json (sync research); other fields are ignored. */
export const nasSyncConfigSchema = z.object({
  devices: z.array(
    z.object({
      /** The bus id, such as `2-1`. */
      id: idSchema,
      label: z.string(),
      pool: z.string().min(1),
      /** `vendor:product:serial`. */
      identity: z.string().optional(),
    }),
  ),
  sync_tasks: z.array(
    z.object({
      id: idSchema,
      device_id: idSchema,
      source: z.string(),
      destination: z.string(),
      username: z.string(),
      password: z.string(),
      enabled: z.boolean(),
    }),
  ),
  /** rsync's short flags, such as `artzh`; nas-sync's default when left out. */
  rsync_options: z.string().optional(),
});

export type NasSyncConfig = z.infer<typeof nasSyncConfigSchema>;
export type NasSyncDevice = NasSyncConfig["devices"][number];
export type NasSyncTask = NasSyncConfig["sync_tasks"][number];

export interface ImportInput {
  readonly config: NasSyncConfig;
  /** The crontab lines after the marker, without blank ones. */
  readonly cronLines: readonly string[];
}

export type ParsedInput = { readonly ok: true; readonly input: ImportInput } | { readonly ok: false; readonly errors: readonly string[] };

/** Never the value: a zod message may quote what it received, and the file holds passwords. */
function describeIssue(issue: z.core.$ZodIssue): string {
  const path = issue.path.length === 0 ? "config.json" : issue.path.map(String).join(".");
  if (issue.code === "invalid_type") return `${path}: should be ${issue.expected === "array" ? "a list" : `a ${issue.expected}`}.`;
  if (issue.code === "too_small") return `${path}: can't be empty.`;
  return `${path}: isn't valid.`;
}

/** Splits the piped input at the marker line and checks config.json. */
export function parseImportInput(text: string): ParsedInput {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const marker = lines.indexOf(CRONTAB_MARKER);
  if (marker === -1) return { ok: false, errors: [`The input has no ${CRONTAB_MARKER} line after config.json.`] };

  let json: unknown;
  try {
    json = JSON.parse(lines.slice(0, marker).join("\n"));
  } catch {
    return { ok: false, errors: ["config.json isn't valid JSON."] };
  }
  const parsed = nasSyncConfigSchema.safeParse(json);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map(describeIssue) };
  const cronLines = lines.slice(marker + 1).filter((line) => line.trim() !== "");
  return { ok: true, input: { config: parsed.data, cronLines } };
}
