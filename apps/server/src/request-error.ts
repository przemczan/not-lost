import type { ErrorBody } from "@notlost/contracts";
import type { FastifyError, FastifyReply } from "fastify";

/**
 * Answers an error Fastify raised before the handler ran, other than a failed validation. A client mistake (a 4xx,
 * such as an empty or malformed JSON body) gets the `{code, message}` shape of every other refusal, which the routes'
 * strict error schemas can serialize; anything else keeps Fastify's own answer.
 */
export function answerRequestError(error: FastifyError, reply: FastifyReply): void {
  const status = error.statusCode;
  if (status === undefined || status < 400 || status >= 500) {
    void reply.send(error);
    return;
  }
  const body: ErrorBody = { code: "invalid-request", message: error.message };
  void reply.code(status).send(body);
}
