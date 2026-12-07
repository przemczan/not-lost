import { HelperUnavailable } from "./errors.ts";
import type { HelperClient } from "./client.ts";

const unavailable = (): never => {
  throw new HelperUnavailable("No helper is configured.");
};

/** A client for a server started without a helper: every call fails as if the socket were missing. */
export function createUnavailableHelperClient(): HelperClient {
  return {
    call: () => Promise.reject(new HelperUnavailable("No helper is configured.")),
    startRsync: () => Promise.reject(new HelperUnavailable("No helper is configured.")),
    attachRsync: () => Promise.reject(new HelperUnavailable("No helper is configured.")),
    listFiles: unavailable,
    readFile: () => Promise.reject(new HelperUnavailable("No helper is configured.")),
  };
}
