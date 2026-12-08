import { z } from "zod";
import { mountpointSchema, sizeBytesSchema } from "./names.ts";

/** The neutral properties of a Dataset or Zvol (platform 0015 › Properties). A Zvol has only `compression` and `readOnly`. */
export const datasetPropertyNames = ["compression", "quotaBytes", "reservationBytes", "mountpoint", "readOnly", "accessTime"] as const;
export const datasetPropertyNameSchema = z.enum(datasetPropertyNames);
export type DatasetPropertyName = z.infer<typeof datasetPropertyNameSchema>;

/** `"off"` or an algorithm, as the host names it. Which algorithms may be set is the helper's check. */
export const compressionSchema = z.string().regex(/^[a-z0-9-]{1,32}$/);

const propertySourceSchema = z.enum(["local", "inherited", "default"]);
export type PropertySource = z.infer<typeof propertySourceSchema>;

function reading<Value extends z.ZodType>(value: Value) {
  return z.strictObject({
    value,
    source: propertySourceSchema,
    /** The full name of the dataset it is inherited from; null unless `source` is `inherited`. */
    inheritedFrom: z.string().nullable(),
    /** What it would be if inherited: the parent's value, or the default on a pool's root dataset. */
    valueIfInherited: value,
  });
}

/** Each property with its value, its source and the value it would take if inherited. A Zvol answers only the first two. */
export const datasetPropertiesSchema = z.strictObject({
  /** A value read outside `compressionAlgorithms` (`on`, `gzip-9`) is answered as it is. */
  compression: reading(z.string()),
  readOnly: reading(z.boolean()),
  /** Null for none. */
  quotaBytes: reading(z.number().int().nonnegative().nullable()).optional(),
  /** Null for none. */
  reservationBytes: reading(z.number().int().nonnegative().nullable()).optional(),
  /** Null for `none` (and `legacy`, read but never set). */
  mountpoint: reading(z.string().nullable()).optional(),
  accessTime: reading(z.boolean()).optional(),
});
export type DatasetProperties = z.infer<typeof datasetPropertiesSchema>;

function change<Value extends z.ZodType>(value: Value) {
  return z.union([value, z.literal("inherit")]).optional();
}

/** The properties to change, each a value or `"inherit"`; one left out stays. */
export const datasetPropertyChangesSchema = z.strictObject({
  compression: change(compressionSchema),
  readOnly: change(z.boolean()),
  quotaBytes: change(sizeBytesSchema.nullable()),
  reservationBytes: change(sizeBytesSchema.nullable()),
  mountpoint: change(mountpointSchema.nullable()),
  accessTime: change(z.boolean()),
});
export type DatasetPropertyChanges = z.infer<typeof datasetPropertyChangesSchema>;

/** At least one change. */
export const someDatasetPropertyChangesSchema = datasetPropertyChangesSchema.refine(
  (changes) => Object.values(changes).some((value) => value !== undefined),
  { message: "Must change at least one property" },
);

/** What a new dataset may set; every other property is inherited. */
export const newDatasetPropertiesSchema = datasetPropertyChangesSchema.pick({ compression: true, quotaBytes: true, mountpoint: true });
export type NewDatasetProperties = z.infer<typeof newDatasetPropertiesSchema>;
