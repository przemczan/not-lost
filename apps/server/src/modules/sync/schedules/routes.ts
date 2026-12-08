import { scheduleTimelineRoute, upcomingRunsRoute } from "@notlost/contracts";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { ScheduleService } from "./service.ts";

/** `GET /api/schedules/upcoming` and `GET /api/schedules/timeline`, under `/api`, so the session guard covers them. */
export function registerScheduleRoutes(app: FastifyInstance, schedules: ScheduleService): void {
  app.withTypeProvider<ZodTypeProvider>().route({
    method: upcomingRunsRoute.method,
    url: upcomingRunsRoute.path,
    schema: { querystring: upcomingRunsRoute.query, response: { 200: upcomingRunsRoute.response } },
    handler: (request) => ({
      timeZone: schedules.timeZone,
      runs: schedules.upcoming({
        limit: request.query.limit,
        ...(request.query.poolId === undefined ? {} : { poolId: request.query.poolId }),
        ...(request.query.diskId === undefined ? {} : { diskId: request.query.diskId }),
      }),
    }),
  });

  app.withTypeProvider<ZodTypeProvider>().route({
    method: scheduleTimelineRoute.method,
    url: scheduleTimelineRoute.path,
    schema: { querystring: scheduleTimelineRoute.query, response: { 200: scheduleTimelineRoute.response } },
    handler: (request) => {
      const from = new Date(request.query.from);
      const to = new Date(request.query.to);
      const { poolId, diskId } = request.query;
      return {
        timeZone: schedules.timeZone,
        from: from.toISOString(),
        to: to.toISOString(),
        ...schedules.timeline({
          from,
          to,
          ...(poolId === undefined ? {} : { poolId }),
          ...(diskId === undefined ? {} : { diskId }),
        }),
      };
    },
  });
}
