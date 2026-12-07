import { connect } from "node:net";
import { z } from "zod";

/** Test only: sends `payload` as it is (never ending the client side: the helper treats that as leaving) and returns everything the helper sent until it closed the connection. */
export function rawRequest(
  socketPath: string,
  payload: string | Buffer,
  options: { readonly endAfterWrite?: boolean } = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = connect(socketPath);
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", reject);
    socket.on("close", () => resolve(Buffer.concat(chunks)));
    socket.on("connect", () => {
      if (options.endAfterWrite === true) socket.end(payload);
      else socket.write(payload);
    });
  });
}

export function parseReplyLines(reply: Buffer): Record<string, unknown>[] {
  return reply
    .toString("utf8")
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => z.record(z.string(), z.unknown()).parse(JSON.parse(line)));
}

export async function request(socketPath: string, operation: string, args: object = {}): Promise<Record<string, unknown>[]> {
  return parseReplyLines(await rawRequest(socketPath, `${JSON.stringify({ operation, arguments: args })}\n`));
}
