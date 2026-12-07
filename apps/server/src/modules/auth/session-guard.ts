import { errorBodySchema, getSessionRoute, healthRoute, signInRoute, signOutRoute } from "@notlost/contracts";
import type { FastifyInstance } from "fastify";
import { isApiPath, pathOf } from "../../api-path.ts";
import { forbiddenRequestBody, passesCsrfCheck } from "../../http/csrf.ts";
import { readSessionToken } from "./cookie.ts";
import type { SessionsService } from "./sessions-service.ts";

const signedOutBody = errorBodySchema.parse({ code: "signed-out", message: "Sign in to continue." });

const publicRoutes = new Set([healthRoute, getSessionRoute, signInRoute, signOutRoute].map((route) => `${route.method} ${route.path}`));

/** Every `/api` request passes the CSRF check, then needs a session, except the public routes (signing out is harmless without one). */
export function registerApiGuard(app: FastifyInstance, sessions: SessionsService): void {
  app.addHook("onRequest", (request, reply, done) => {
    if (!isApiPath(request.url)) {
      done();
    } else if (!passesCsrfCheck(request)) {
      void reply.code(403).send(forbiddenRequestBody);
    } else if (
      !publicRoutes.has(`${request.method} ${pathOf(request.url)}`) &&
      !sessions.isSignedIn(readSessionToken(request.headers.cookie))
    ) {
      void reply.code(401).send(signedOutBody);
    } else {
      done();
    }
  });
}
