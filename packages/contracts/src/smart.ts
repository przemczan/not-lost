import { z } from "zod";

/** The schemas of a disk's SMART report; the shape and its meaning are `SmartReport` of the host package. */
export const smartAttributeSchema = z.strictObject({
  id: z.number().int(),
  name: z.string(),
  value: z.number().int(),
  worst: z.number().int(),
  threshold: z.number().int(),
  raw: z.string(),
  prefailure: z.boolean(),
  failing: z.enum(["now", "past"]).nullable(),
});

export type SmartAttribute = z.infer<typeof smartAttributeSchema>;

export const smartSelfTestSchema = z.strictObject({
  result: z.enum(["passed", "failed", "not-completed"]),
  description: z.string(),
  atPowerOnHours: z.number().nullable(),
});

export type SmartSelfTest = z.infer<typeof smartSelfTestSchema>;

export const smartNvmeHealthSchema = z.strictObject({
  criticalWarning: z.number().int().nonnegative(),
  percentageUsed: z.number().nullable(),
  availableSparePercent: z.number().nullable(),
  mediaErrors: z.number().nullable(),
});

export type SmartNvmeHealth = z.infer<typeof smartNvmeHealthSchema>;

export const smartReportSchema = z.strictObject({
  protocol: z.enum(["ata", "nvme"]),
  passed: z.boolean().nullable(),
  model: z.string().nullable(),
  serial: z.string().nullable(),
  firmware: z.string().nullable(),
  capacityBytes: z.number().nullable(),
  temperatureCelsius: z.number().nullable(),
  powerOnHours: z.number().nullable(),
  powerCycles: z.number().nullable(),
  reallocatedSectors: z.number().nullable(),
  pendingSectors: z.number().nullable(),
  offlineUncorrectable: z.number().nullable(),
  crcErrors: z.number().nullable(),
  lastSelfTest: smartSelfTestSchema.nullable(),
  attributes: z.array(smartAttributeSchema).readonly(),
  nvme: smartNvmeHealthSchema.nullable(),
});

export type SmartReport = z.infer<typeof smartReportSchema>;

export const smartReadingSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("report"), report: smartReportSchema }),
  z.strictObject({ kind: z.literal("unavailable"), reason: z.string() }),
]);

export type SmartReading = z.infer<typeof smartReadingSchema>;
