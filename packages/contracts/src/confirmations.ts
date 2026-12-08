import { z } from "zod";
import { confirmationRequestSchema, issuedConfirmationSchema } from "./helper/operations.ts";

/** What a confirmation is asked for: the operation and its target, as the helper takes them (platform 0016). */
export const issueConfirmationBodySchema = confirmationRequestSchema;
export type IssueConfirmationBody = z.infer<typeof issueConfirmationBodySchema>;

/** The helper's confirmation as it issued it: its id, the phrase to type, the preview and when it expires. */
export const issuedConfirmationResponseSchema = issuedConfirmationSchema;
export type IssuedConfirmation = z.infer<typeof issuedConfirmationResponseSchema>;

/**
 * Why a confirmation or the operation it guards was refused, for the typed confirmation dialog: the target reasons
 * (`target-in-use`, `target-system`) before any preview, and the confirmation reasons when the operation is sent.
 */
export const confirmationRefusalCodes = [
  "target-in-use",
  "target-system",
  "confirmation-required",
  "confirmation-mismatch",
  "confirmation-expired",
  "confirmation-stale",
] as const;
export const confirmationRefusalCodeSchema = z.enum(confirmationRefusalCodes);
export type ConfirmationRefusalCode = z.infer<typeof confirmationRefusalCodeSchema>;

/**
 * `POST /api/confirmations`: 200 with the issued confirmation; 409 `target-in-use`, `target-system`, `root-dataset`
 * or `busy`, and for a zvol `not-a-zvol`, `invalid-size`, `same-size` or `not-a-shrink` (a resize that isn't a
 * shrink); 404 `not-found`; 409 `asleep` when the target's Pool isn't imported, `read-only` while it is open
 * read-only (devices 0012). `disk.wipe` takes a USB disk that
 * isn't added (409 `already-added`), so needs no Pool of NotLost's. `pool.destroy` takes one of NotLost's Pools while
 * it is imported (devices 0011), or a pool a preparation created that has no Pool yet. `pool.replaceMirrorDisk`
 * takes an imported Mirror Pool, the stored member that leaves (404 `not-found` otherwise) and a USB disk being
 * prepared (409 `not-prepared` otherwise); its phrase is the pool's name.
 */
export const issueConfirmationRoute = {
  method: "POST",
  path: "/api/confirmations",
  body: issueConfirmationBodySchema,
  response: issuedConfirmationResponseSchema,
} as const;
