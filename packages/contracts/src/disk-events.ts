import { z } from "zod";
import { diskAdditionSchema, diskDetailSchema, type StreamKind } from "./disks.ts";
import { diskPreparationEventSchema } from "./preparation.ts";

export const diskStateEventSchema = z.strictObject({ type: z.literal("disk.state"), disk: diskDetailSchema });

export const diskAdditionEventSchema = z.strictObject({ type: z.literal("disk.addition"), addition: diskAdditionSchema });

/** A Disk NotLost forgot, as its last Pool was destroyed (devices 0011). */
export const diskRemovedEventSchema = z.strictObject({ type: z.literal("disk.removed"), diskId: z.string() });

export const diskEventSchema = z.discriminatedUnion("type", [
  diskStateEventSchema,
  diskRemovedEventSchema,
  diskAdditionEventSchema,
  diskPreparationEventSchema,
]);

export type DiskEvent = z.infer<typeof diskEventSchema>;

/**
 * `GET /api/disks/events`: a full-state stream. On connect one `disk.state` per disk, then `disk.state` on each
 * change, `disk.removed` when a Disk is forgotten, `disk.addition` for each step of an addition and
 * `disk.preparation` for each change of a preparation. The
 * SSE `event:` name is the event's `type`, and `data:` is the event's JSON. No ids; a heartbeat comment goes out every
 * 25 s.
 */
export const diskEventsRoute = {
  method: "GET",
  path: "/api/disks/events",
  stream: "full-state" satisfies StreamKind,
  events: diskEventSchema,
} as const;
