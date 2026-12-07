import { noticeSummaryRoute } from "@notlost/contracts";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";

/** Where each feature says how many notices it holds that the admin has not seen. */
export class NoticeRegistry {
  readonly #providers = new Map<string, () => number>();

  register(name: string, unseen: () => number): void {
    this.#providers.set(name, unseen);
  }

  unseenCount(): number {
    let total = 0;
    for (const unseen of this.#providers.values()) total += unseen();
    return total;
  }
}

/** `GET /api/notices/summary`, from its contract. */
export function registerNoticesRoute(app: FastifyInstance, notices: NoticeRegistry): void {
  app.withTypeProvider<ZodTypeProvider>().route({
    method: noticeSummaryRoute.method,
    url: noticeSummaryRoute.path,
    schema: { response: { 200: noticeSummaryRoute.response } },
    handler: () => ({ unseen: notices.unseenCount() }),
  });
}
