import { errorBodySchema, healthRoute } from "@notlost/contracts";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

/** `GET /api/health`, from its contract. */
export function registerHealthRoute(app: FastifyInstance): void {
  app.withTypeProvider<ZodTypeProvider>().route({
    method: healthRoute.method,
    url: healthRoute.path,
    schema: { response: { 200: healthRoute.response, 500: errorBodySchema } },
    handler: () => ({ status: "ok" as const }),
  });
}
