import type { z } from "zod";

/** How long to wait before opening a stream again once the browser has given up on it. */
export const RECONNECT_MS = 10_000;

/** The event a stream sent, parsed with its contract; undefined for anything that doesn't match it. */
export function parseStreamEvent<Schema extends z.ZodType>(schema: Schema, message: Event): z.output<Schema> | undefined {
  if (!(message instanceof MessageEvent) || typeof message.data !== "string") return undefined;
  let data: unknown;
  try {
    data = JSON.parse(message.data);
  } catch {
    return undefined;
  }
  const parsed = schema.safeParse(data);
  return parsed.success ? parsed.data : undefined;
}
