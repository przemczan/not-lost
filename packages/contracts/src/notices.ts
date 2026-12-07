import { z } from "zod";

export const noticeSummarySchema = z.strictObject({
  unseen: z.number().int().min(0),
});

export type NoticeSummary = z.infer<typeof noticeSummarySchema>;

/** `GET /api/notices/summary`: how many notices are unseen, for the Run history badge. */
export const noticeSummaryRoute = {
  method: "GET",
  path: "/api/notices/summary",
  response: noticeSummarySchema,
} as const;
