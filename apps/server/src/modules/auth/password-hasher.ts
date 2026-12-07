import { randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";

/** argon2id: m = 64 MiB, t = 3, p = 1, 32-byte output (the same as the sibling project). */
const parameters = { memoryCost: 65_536, timeCost: 3, parallelism: 1, outputLen: 32 };

export interface PasswordHasher {
  /** A PHC string. */
  hash(password: string): Promise<string>;
  /** False for a wrong password and for a hash that can't be read. */
  verify(phc: string, password: string): Promise<boolean>;
  /** Verifies against a throwaway hash, so a missing password takes as long as a wrong one. */
  verifyDummy(password: string): Promise<void>;
}

const verifySafely = (phc: string, password: string): Promise<boolean> => verify(phc, password).catch(() => false);

export function createPasswordHasher(): PasswordHasher {
  let dummy: Promise<string> | undefined;
  return {
    hash: (password) => hash(password, parameters),
    verify: verifySafely,
    async verifyDummy(password) {
      dummy ??= hash(randomBytes(16).toString("hex"), parameters);
      await verifySafely(await dummy, password);
    },
  };
}
