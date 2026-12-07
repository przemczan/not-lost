import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SecretDecryptionError,
  SecretKeyUnavailableError,
  type SecretKey,
  decryptSecret,
  encryptSecret,
  generateSecretKey,
  loadSecretKey,
  smbShareAdditionalData,
} from "./index.ts";

let directory = "";
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "notlost-secrets-"));
});
afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function keyFile(content: string, mode = 0o600): string {
  const path = join(directory, "master.key");
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

const binding = { id: "11111111-1111-4111-8111-111111111111", address: "//nas/data", username: "alice" };

describe("key file", () => {
  it("loads a generated key", () => {
    const key = loadSecretKey(keyFile(generateSecretKey()), { requireRootOwned: false });
    expect(key.bytes).toHaveLength(32);
  });

  it("refuses a missing file, a wrong mode and a wrong length", () => {
    const options = { requireRootOwned: false };
    expect(() => loadSecretKey(join(directory, "none"), options)).toThrow(SecretKeyUnavailableError);
    expect(() => loadSecretKey(keyFile(generateSecretKey(), 0o640), options)).toThrow(/0600/);
    expect(() => loadSecretKey(keyFile("c2hvcnQ=\n"), options)).toThrow(/32 bytes/);
  });

  it.skipIf(process.getuid?.() === 0)("refuses a wrong owner", () => {
    expect(() => loadSecretKey(keyFile(generateSecretKey()), { requireRootOwned: true })).toThrow(/root/);
  });
});

describe("secrets", () => {
  let key: SecretKey;
  beforeEach(() => {
    key = loadSecretKey(keyFile(generateSecretKey()), { requireRootOwned: false });
  });

  it("round-trips and uses the v1 format with a fresh nonce", () => {
    const first = encryptSecret(key, "p@ss:word", binding);
    const second = encryptSecret(key, "p@ss:word", binding);
    expect(first).toMatch(/^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/);
    expect(first).not.toBe(second);
    expect(decryptSecret(key, first, binding)).toBe("p@ss:word");
    expect(first).not.toContain("p@ss");
  });

  it("fails on tampering and on a changed id, address or username", () => {
    const blob = encryptSecret(key, "secret", binding);
    const [version = "", nonce = "", sealed = ""] = blob.split(".");
    const flipped = Buffer.from(sealed, "base64");
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    expect(() => decryptSecret(key, [version, nonce, flipped.toString("base64")].join("."), binding)).toThrow(SecretDecryptionError);
    expect(() => decryptSecret(key, blob, { ...binding, id: "22222222-2222-4222-8222-222222222222" })).toThrow(SecretDecryptionError);
    expect(() => decryptSecret(key, blob, { ...binding, address: "//evil/data" })).toThrow(SecretDecryptionError);
    expect(() => decryptSecret(key, blob, { ...binding, username: "bob" })).toThrow(SecretDecryptionError);
    expect(() => decryptSecret(key, "v2.a.b", binding)).toThrow(SecretDecryptionError);
    const otherKey = loadSecretKey(keyFile(generateSecretKey()), { requireRootOwned: false });
    expect(() => decryptSecret(otherKey, blob, binding)).toThrow(SecretDecryptionError);
  });

  it("does not let a ':' move between address and username", () => {
    const a = { id: binding.id, address: "//nas:a", username: "b" };
    const b = { id: binding.id, address: "//nas", username: "a:b" };
    expect(smbShareAdditionalData(a).equals(smbShareAdditionalData(b))).toBe(false);
    expect(() => decryptSecret(key, encryptSecret(key, "x", a), b)).toThrow(SecretDecryptionError);
  });

  it("binds the exact AAD format", () => {
    expect(smbShareAdditionalData(binding).toString("utf8")).toBe(
      '["notlost:smb-share","11111111-1111-4111-8111-111111111111","//nas/data","alice"]',
    );
  });
});
