import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { fstatSync, openSync, readFileSync, closeSync, constants } from "node:fs";

const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const BLOB_VERSION = "v1";

/** The key file is missing, unreadable, malformed or has the wrong owner or mode. */
export class SecretKeyUnavailableError extends Error {
  override name = "SecretKeyUnavailableError";
}

/** A blob that does not decrypt: tampered with, bound to other fields, or made with another key. */
export class SecretDecryptionError extends Error {
  override name = "SecretDecryptionError";
}

export interface LoadSecretKeyOptions {
  /** The key must belong to root. Tests switch this off; the helper never does. */
  readonly requireRootOwned: boolean;
}

export interface SecretKey {
  readonly bytes: Buffer;
}

/** A fresh key as the key file holds it: base64 of 32 random bytes and a newline. */
export function generateSecretKey(): string {
  return `${randomBytes(KEY_BYTES).toString("base64")}\n`;
}

function errnoCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

/**
 * Reads the key file: one line of base64 holding 32 bytes, mode 0600 and, when asked, owned by root.
 * The checks run on the opened file, so the file cannot change between check and read.
 */
export function loadSecretKey(path: string, options: LoadSecretKeyOptions): SecretKey {
  let descriptor: number;
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    throw new SecretKeyUnavailableError(`The key file cannot be opened: ${errnoCode(error) ?? "error"}.`);
  }
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) throw new SecretKeyUnavailableError("The key path is not a regular file.");
    if ((stat.mode & 0o777) !== 0o600) throw new SecretKeyUnavailableError("The key file must have mode 0600.");
    if (options.requireRootOwned && stat.uid !== 0) throw new SecretKeyUnavailableError("The key file must be owned by root.");
    const text = readFileSync(descriptor, "utf8");
    const bytes = Buffer.from(text.trim(), "base64");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text.trim()) || bytes.length !== KEY_BYTES) {
      throw new SecretKeyUnavailableError("The key file must hold one line of base64 for 32 bytes.");
    }
    return { bytes };
  } finally {
    closeSync(descriptor);
  }
}

/** The fields a stored password is bound to. The password cannot be copied to another row or server. */
export interface SmbShareBinding {
  readonly id: string;
  readonly address: string;
  readonly username: string;
}

/** The exact AAD: JSON, not joined text, because an address or a username may contain `:`. */
export function smbShareAdditionalData({ id, address, username }: SmbShareBinding): Buffer {
  return Buffer.from(JSON.stringify(["notlost:smb-share", id, address, username]), "utf8");
}

/** `v1.<base64 nonce>.<base64 ciphertext and tag>`, AES-256-GCM with a fresh random nonce. */
export function encryptSecret(key: SecretKey, plaintext: string, binding: SmbShareBinding): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key.bytes, nonce);
  cipher.setAAD(smbShareAdditionalData(binding));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return [BLOB_VERSION, nonce.toString("base64"), ciphertext.toString("base64")].join(".");
}

export function decryptSecret(key: SecretKey, blob: string, binding: SmbShareBinding): string {
  const parts = blob.split(".");
  if (parts.length !== 3 || parts[0] !== BLOB_VERSION) throw new SecretDecryptionError("Unknown secret format.");
  const nonce = Buffer.from(parts[1] ?? "", "base64");
  const sealed = Buffer.from(parts[2] ?? "", "base64");
  if (nonce.length !== NONCE_BYTES || sealed.length < TAG_BYTES) throw new SecretDecryptionError("Malformed secret.");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key.bytes, nonce);
    decipher.setAAD(smbShareAdditionalData(binding));
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretDecryptionError("The secret does not match its key or its share.");
  }
}
