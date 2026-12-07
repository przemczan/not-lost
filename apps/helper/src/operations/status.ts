import { HELPER_PROTOCOL_VERSION } from "@notlost/contracts";
import { SecretKeyUnavailableError } from "@notlost/core";
import type { HelperContext } from "../context.ts";
import type { Handlers } from "../types.ts";

function isKeyPresent(context: HelperContext): boolean {
  try {
    context.loadKey();
    return true;
  } catch (error) {
    if (error instanceof SecretKeyUnavailableError) return false;
    throw error;
  }
}

export function statusHandlers(context: HelperContext): Handlers<"helper.status"> {
  return {
    "helper.status": async () => ({
      version: context.version,
      protocol: HELPER_PROTOCOL_VERSION,
      keyPresent: isKeyPresent(context),
      runs: context.runs.activeCount(),
    }),
  };
}
