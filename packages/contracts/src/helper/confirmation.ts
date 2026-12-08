import { z } from "zod";
import { uuidSchema } from "./names.ts";

export const MAX_CONFIRMATION_TYPED_LENGTH = 300;

/**
 * The `confirmation` argument of a destructive operation (platform 0016): the id `confirmation.issue` answered and
 * the text the user typed, passed on as typed. The helper alone compares it with the phrase.
 */
export const confirmationArgument = z.strictObject({
  id: uuidSchema,
  typed: z.string().max(MAX_CONFIRMATION_TYPED_LENGTH),
});

export type ConfirmationArgument = z.infer<typeof confirmationArgument>;
