import { auditRoute } from "@notlost/contracts";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import type { AuditLog } from "./audit-log.ts";

/** `GET /api/audit`, from its contract. */
export function registerAuditRoute(app: FastifyInstance, audit: AuditLog): void {
  app.withTypeProvider<ZodTypeProvider>().route({
    method: auditRoute.method,
    url: auditRoute.path,
    schema: { querystring: auditRoute.query, response: { 200: auditRoute.response } },
    handler: (request) => audit.list(request.query),
  });
}
