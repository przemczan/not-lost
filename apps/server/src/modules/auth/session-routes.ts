import { getSessionRoute, signInRoute, signOutRoute, errorBodySchema } from "@notlost/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { clearedSessionCookie, readSessionToken, sessionCookie } from "./cookie.ts";
import type { SessionsService } from "./sessions-service.ts";
import type { SignInService } from "./sign-in-service.ts";

/** `GET`, `POST` and `DELETE /api/session`, from their contracts. */
export function registerSessionRoutes(
  app: FastifyInstance,
  signIn: SignInService,
  sessions: SessionsService,
  /** The host's IANA time zone, which the screens show times in. */
  timeZone: string,
): void {
  const typed = app.withTypeProvider<ZodTypeProvider>();

  typed.route({
    method: getSessionRoute.method,
    url: getSessionRoute.path,
    schema: { response: { 200: getSessionRoute.response, 500: errorBodySchema } },
    handler: (request) => ({
      signedIn: sessions.isSignedIn(readSessionToken(request.headers.cookie)),
      pausedUntil: signIn.pausedUntil(),
      passwordSet: signIn.hasPassword(),
      timeZone,
    }),
  });

  typed.route({
    method: signInRoute.method,
    url: signInRoute.path,
    schema: {
      body: signInRoute.body,
      response: { 204: z.undefined(), 401: signInRoute.errors[401], 409: signInRoute.errors[409], 429: signInRoute.errors[429] },
    },
    handler: async (request, reply) => {
      const result = await signIn.signIn(request.body.password);
      switch (result.outcome) {
        case "signed-in":
          sessions.revoke(readSessionToken(request.headers.cookie));
          return reply
            .header("set-cookie", sessionCookie(sessions.create(), request.protocol === "https"))
            .code(204)
            .send();
        case "wrong-password":
          return reply.code(401).send({ code: "wrong-password", message: "That password is not right.", triesLeft: result.triesLeft });
        case "paused":
          return reply
            .code(429)
            .send({ code: "sign-in-paused", message: "Sign-in is paused for a while.", pausedUntil: result.pausedUntil });
        default:
          return reply.code(409).send({ code: "password-not-set", message: "No password is set yet." });
      }
    },
  });

  typed.route({
    method: signOutRoute.method,
    url: signOutRoute.path,
    handler: (request, reply) => {
      sessions.revoke(readSessionToken(request.headers.cookie));
      return reply
        .header("set-cookie", clearedSessionCookie(request.protocol === "https"))
        .code(204)
        .send();
    },
  });
}
