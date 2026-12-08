import { MEBIBYTE } from "@notlost/contracts";
import { type Parsed, datasetErrorText } from "../datasets/index.ts";
import { errorCode, errorMessage } from "../disks/index.ts";
import { bytesTyped, sizeAmountOf, type SizeAmount } from "../ui/index.ts";

// How Pool › Zvols reads a typed size and says a refusal (devices 0010).

/** Why a size can't be a zvol's: the helper's rule, a whole number of MiB of at least 1 MiB. */
export const ZVOL_SIZE_MIN_TEXT = "A zvol is at least 1 MiB.";
export const ZVOL_SIZE_HINT = "Rounded down to a whole MiB.";
export const INVALID_SIZE_TEXT = "The size must be a whole number of MiB, at least 1 MiB.";
export const SAME_SIZE_TEXT = "That's the size it has now.";

/** The bytes of a typed size, rounded down to a whole MiB, or why it can't be a zvol's size. */
export function zvolSizeOf(size: SizeAmount): Parsed<number> {
  const bytes = bytesTyped(size);
  if (bytes === null) return { ok: false, problem: "Enter a size above 0." };
  const whole = Math.floor(bytes / MEBIBYTE) * MEBIBYTE;
  if (whole < MEBIBYTE) return { ok: false, problem: ZVOL_SIZE_MIN_TEXT };
  if (!Number.isSafeInteger(whole)) return { ok: false, problem: "That size is too large." };
  return { ok: true, value: whole };
}

/**
 * Whether a typed size reads as `sizeBytes` does in the size input, to its 3 decimals. The input shows a size such as
 * 100 GiB as "107.374 GB", which rounds down below it, so that text stands for the size it shows, not a shrink.
 */
export function showsSize(size: SizeAmount, sizeBytes: number): boolean {
  const bytes = bytesTyped(size);
  if (bytes === null) return false;
  const typed = sizeAmountOf(bytes);
  const shown = sizeAmountOf(sizeBytes);
  return typed.amount === shown.amount && typed.unit === shown.unit;
}

/**
 * What a refused or failed zvol change says: holders for `target-in-use` with the host's detail, the size rules, the
 * busy sentence for a run or a busy Pool, else the server's message (such as the host's "out of space").
 */
export function zvolErrorText(zvol: string, error: unknown): string {
  switch (errorCode(error)) {
    case "target-in-use":
      return `${zvol} is in use: it has holders. ${errorMessage(error)}`;
    case "invalid-size":
      return INVALID_SIZE_TEXT;
    case "same-size":
      return SAME_SIZE_TEXT;
    default:
      return datasetErrorText(error);
  }
}
