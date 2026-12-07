import { z } from "zod";

/** The body of every error answer of the API: a stable `code` for the UI and a message for people. */
export const errorBodySchema = z.strictObject({
  code: z.string(),
  message: z.string(),
});

export type ErrorBody = z.infer<typeof errorBodySchema>;
