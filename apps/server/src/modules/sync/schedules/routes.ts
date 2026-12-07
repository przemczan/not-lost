import { upcomingRunsRoute } from "@notlost/contracts";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { ScheduleService } from "./service.ts";

/** `GET /api/schedules/upcoming`, under `/api`, so the session guard covers it. */
export function registerScheduleRoutes(app: FastifyInstance, schedules: ScheduleService): void {
  app.withTypeProvider<ZodTypeProvider>().route({
    method: upcomingRunsRoute.method,
    url: upcomingRunsRoute.path,
    schema: { querystring: upcomingRunsRoute.query, response: { 200: upcomingRunsRoute.response } },
    handler: (request) => ({
      timeZone: schedules.timeZone,
      runs: schedules.upcoming({
        limit: request.query.limit,
        ...(request.query.diskId === undefined ? {} : { diskId: request.query.diskId }),
      }),
    }),
  });
}
