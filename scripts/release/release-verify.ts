/**
 * Checking a release's signature the way the one-line installer does (bootstrap-install.sh): the
 * Ed25519 signature over SHA256SUMS with the pinned keys of deploy/keys/release-signing/, and the
 * shape of SHA256SUMS and SHA256SUMS.sig. The sign job uses it to refuse what no host would accept,
 * and the tests use it to check the installer's own openssl check against it.
 *
 * It imports only `node:` built-ins.
 */
import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

/** What a release's own files can be refused for. */
export type ReleaseVerifyProblem = "unsigned" | "signature-invalid" | "checksum-mismatch";

export class ReleaseVerifyError extends Error {
  override readonly name = "ReleaseVerifyError";
  readonly problem: ReleaseVerifyProblem;

  constructor(problem: ReleaseVerifyProblem, message: string) {
    super(message);
    this.problem = problem;
  }
}

/** The caps bootstrap-install.sh downloads under; a test checks the two agree. */
export const MAX_SIGNATURE_FILE_BYTES = 4096;
export const MAX_CHECKSUMS_FILE_BYTES = 16 * 1024;
export const MAX_TARBALL_BYTES = 256 * 1024 * 1024;
export const MAX_SIGNATURE_LINES = 4;
/** No key is pinned until the maintainer generates the first one (docs/platform/install.md). */
export const MIN_TRUSTED_KEYS = 0;
export const MAX_TRUSTED_KEYS = 4;

export const CHECKSUMS_FILE = "SHA256SUMS";
export const SIGNATURE_FILE = "SHA256SUMS.sig";

/** The key id: the first 16 hex digits of the SHA-256 of the key's raw 32 bytes. */
export function signingKeyId(publicKey: KeyObject): string {
  const raw = publicKey.export({ format: "jwk" }).x;
  if (publicKey.asymmetricKeyType !== "ed25519" || raw === undefined) throw new TypeError("not an Ed25519 public key");
  return createHash("sha256").update(Buffer.from(raw, "base64url")).digest("hex").slice(0, 16);
}

/** The pinned keys by key id. */
export type TrustedKeys = ReadonlyMap<string, KeyObject>;

const KEY_FILE_PATTERN = /^([0-9a-f]{16})\.pem$/;

/**
 * Reads the keys the repository pins, `<key id>.pem` each (SPKI PEM); other files, such as the
 * folder's .gitkeep, are not keys. Refuses the whole folder when a key file isn't an Ed25519 public
 * key or isn't named by its own id, or when it holds more than 4 keys.
 */
export async function readTrustedKeys(folder: string): Promise<TrustedKeys> {
  const names = (await readdir(folder)).filter((name) => name.endsWith(".pem")).toSorted();
  if (names.length > MAX_TRUSTED_KEYS) throw new Error(`${folder} holds ${names.length} keys; a release pins at most ${MAX_TRUSTED_KEYS}`);
  const keys = new Map<string, KeyObject>();
  for (const name of names) {
    const id = KEY_FILE_PATTERN.exec(name)?.[1];
    if (id === undefined) throw new Error(`${name} is not named <key id>.pem`);
    const key = createPublicKey(await readFile(join(folder, name)));
    if (key.asymmetricKeyType !== "ed25519") throw new Error(`${name} is not an Ed25519 public key`);
    if (signingKeyId(key) !== id) throw new Error(`${name} is not named by its key id`);
    keys.set(id, key);
  }
  return keys;
}

export interface SignatureLine {
  readonly keyId: string;
  readonly signature: Buffer;
}

const SIGNATURE_LINE_PATTERN = /^ed25519 ([0-9a-f]{16}) ([A-Za-z0-9+/]{86}==)$/;

/**
 * Parses `SHA256SUMS.sig`: UTF-8, at most 4 KiB, 1 to 4 lines `ed25519 <key id> <base64 signature>`,
 * each ending in a newline. Any other shape refuses the whole file (`signature-invalid`).
 */
export function parseSignatureFile(content: Uint8Array): SignatureLine[] {
  if (content.byteLength > MAX_SIGNATURE_FILE_BYTES) throw new ReleaseVerifyError("signature-invalid", "the signature file is too large");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    throw new ReleaseVerifyError("signature-invalid", "the signature file is not UTF-8");
  }
  if (!text.endsWith("\n")) throw new ReleaseVerifyError("signature-invalid", "the signature file doesn't end in a newline");
  const lines = text.slice(0, -1).split("\n");
  if (lines.length < 1 || lines.length > MAX_SIGNATURE_LINES) {
    throw new ReleaseVerifyError("signature-invalid", "the signature file must have 1 to 4 lines");
  }
  const seen = new Set<string>();
  return lines.map((line) => {
    const match = SIGNATURE_LINE_PATTERN.exec(line);
    const keyId = match?.[1];
    const signature = match?.[2];
    if (keyId === undefined || signature === undefined) throw new ReleaseVerifyError("signature-invalid", "a signature line is malformed");
    if (seen.has(keyId)) throw new ReleaseVerifyError("signature-invalid", "a key signs twice");
    seen.add(keyId);
    const bytes = Buffer.from(signature, "base64");
    if (bytes.byteLength !== 64) throw new ReleaseVerifyError("signature-invalid", "a signature is not 64 bytes");
    return { keyId, signature: bytes };
  });
}

/**
 * Verifies `SHA256SUMS` against its signature file with the trusted keys. Lines of keys it doesn't
 * trust are skipped; it accepts only when at least one trusted line verifies and none fails.
 * Answers the key id that verified it (the first trusted line's).
 */
export function verifyChecksumsSignature(checksums: Uint8Array, signatureFile: Uint8Array, trustedKeys: TrustedKeys): string {
  const trustedLines = parseSignatureFile(signatureFile).filter((line) => trustedKeys.has(line.keyId));
  const [first] = trustedLines;
  if (first === undefined) throw new ReleaseVerifyError("unsigned", "no signature by a trusted key");
  for (const line of trustedLines) {
    const key = trustedKeys.get(line.keyId);
    if (key === undefined || !verify(null, checksums, key, line.signature)) {
      throw new ReleaseVerifyError("signature-invalid", `the signature by ${line.keyId} doesn't verify`);
    }
  }
  return first.keyId;
}

const CHECKSUM_LINE_PATTERN = /^([0-9a-f]{64}) {2}([A-Za-z0-9][A-Za-z0-9._+-]*)$/;

/**
 * Parses `SHA256SUMS`: `<64 lower-case hex>  <file name>` per line, each ending in a newline, each
 * name once. Anything else is `checksum-mismatch`, as the file can't vouch for the tarball.
 */
export function parseChecksums(content: Uint8Array): ReadonlyMap<string, string> {
  if (content.byteLength > MAX_CHECKSUMS_FILE_BYTES) throw new ReleaseVerifyError("checksum-mismatch", "SHA256SUMS is too large");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(content);
  } catch {
    throw new ReleaseVerifyError("checksum-mismatch", "SHA256SUMS is not UTF-8");
  }
  if (!text.endsWith("\n")) throw new ReleaseVerifyError("checksum-mismatch", "SHA256SUMS doesn't end in a newline");
  const checksums = new Map<string, string>();
  for (const line of text.slice(0, -1).split("\n")) {
    const match = CHECKSUM_LINE_PATTERN.exec(line);
    const digest = match?.[1];
    const name = match?.[2];
    if (digest === undefined || name === undefined) throw new ReleaseVerifyError("checksum-mismatch", "SHA256SUMS has a malformed line");
    if (checksums.has(name)) throw new ReleaseVerifyError("checksum-mismatch", "SHA256SUMS lists a file twice");
    checksums.set(name, digest);
  }
  return checksums;
}
