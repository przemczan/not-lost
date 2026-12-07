import { MAX_SECRET_PLAINTEXT_BYTES } from "@notlost/contracts";
import { encryptSecret } from "@notlost/core";
import type { HelperContext } from "../context.ts";
import { invalidArguments } from "../failure.ts";
import type { Handlers } from "../types.ts";

export function secretsHandlers(context: HelperContext): Handlers<"secrets.encrypt"> {
  return {
    // Encrypt only: the helper has no operation that hands a decrypted password back.
    "secrets.encrypt": async ({ shareId, address, username, plaintext }) => {
      if (Buffer.byteLength(plaintext, "utf8") > MAX_SECRET_PLAINTEXT_BYTES) {
        throw invalidArguments(`The secret is longer than ${MAX_SECRET_PLAINTEXT_BYTES} bytes.`);
      }
      const ciphertext = encryptSecret(context.loadKey(), plaintext, { id: shareId, address, username });
      return { ciphertext };
    },
  };
}
