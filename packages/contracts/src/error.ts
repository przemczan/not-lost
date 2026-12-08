import { z } from "zod";

/** The body of every error answer of the API: a stable `code` for the UI and a message for people. */
export const errorBodySchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  /** The property a dataset property change refused (devices 0009), so the UI shows the message on its field. */
  property: z.string().optional(),
});

export type ErrorBody = z.infer<typeof errorBodySchema>;
