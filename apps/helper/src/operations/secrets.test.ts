import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { toHelperFailure } from "../failure.ts";
import { createTestHost } from "../testing/context.ts";
import { secretsHandlers } from "./secrets.ts";

const SHARE_ID = "11111111-1111-4111-8111-111111111111";
const signal = new AbortController().signal;
const directories: string[] = [];

function host(withoutKey = false) {
  const tmpDir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "secrets-"));
  directories.push(tmpDir);
  return createTestHost({ tmpDir, withoutKey });
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const args = (plaintext: string) => ({ shareId: SHARE_ID, address: "//nas/share", username: "alice", plaintext });

describe("secrets.encrypt", () => {
  it("returns a ciphertext that is not the plaintext", async () => {
    const { context } = host();
    const { ciphertext } = await secretsHandlers(context)["secrets.encrypt"](args("hunter2"), { signal });
    expect(ciphertext.startsWith("v1.")).toBe(true);
    expect(ciphertext).not.toContain("hunter2");
  });

  it("accepts exactly 1 KiB in bytes and refuses one byte more", async () => {
    const { context } = host();
    const handler = secretsHandlers(context)["secrets.encrypt"];
    await expect(handler(args("a".repeat(1024)), { signal })).resolves.toHaveProperty("ciphertext");
    const refusal = await handler(args("a".repeat(1025)), { signal }).catch((error: unknown) => toHelperFailure(error));
    expect(refusal).toMatchObject({ code: "InvalidArguments" });
    // 513 two-byte characters are 1026 bytes but only 513 characters.
    const multibyte = await handler(args("é".repeat(513)), { signal }).catch((error: unknown) => toHelperFailure(error));
    expect(multibyte).toMatchObject({ code: "InvalidArguments" });
  });

  it("answers SecretKeyUnavailable without a key file", async () => {
    const { context } = host(true);
    const handlers = secretsHandlers(context);
    const error = await handlers["secrets.encrypt"](args("hunter2"), { signal }).catch((caught: unknown) => caught);
    expect(toHelperFailure(error).code).toBe("SecretKeyUnavailable");
  });
});
