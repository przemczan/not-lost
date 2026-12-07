import { z } from "zod";

export const healthSchema = z.strictObject({
  status: z.literal("ok"),
});

export type Health = z.infer<typeof healthSchema>;

/** `GET /api/health`: the process is up and serving. */
export const healthRoute = {
  method: "GET",
  path: "/api/health",
  response: healthSchema,
} as const;
