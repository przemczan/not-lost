import type { CreateZvolBody, DestroyZvolBody, ResizeZvolBody, ZvolErrorCode } from "@notlost/contracts";

/** Why a zvol change failed: one of the API's codes, or the helper out of reach (503). */
export type ZvolServiceErrorCode = ZvolErrorCode | "helper-unavailable";

export class ZvolError extends Error {
  override name = "ZvolError";
  readonly code: ZvolServiceErrorCode;

  constructor(code: ZvolServiceErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/**
 * Creating, resizing and destroying a Pool's zvols (devices 0010). Each needs the Pool imported, touches its hand
 * lease and runs on the Pool's operation queue, as a dataset change does. Throws `ZvolError`.
 */
export interface ZvolService {
  /** Inside one of the Pool's filesystems, thin when `sparse`. No run or browse check, and no audit entry. */
  create(poolId: string, body: CreateZvolBody): Promise<void>;
  /**
   * `zfs set volsize`. A grow needs no confirmation and is never refused by a run or a browse session. A shrink needs a
   * typed confirmation, is refused while a run copies into the Pool or a browse session is open (unless
   * `endBrowsing`), and writes a `zvol-shrink` audit entry whenever the command ran.
   */
  resize(poolId: string, body: ResizeZvolBody): Promise<void>;
  /**
   * `zfs destroy -r` of the zvol and its snapshots after a typed confirmation; refused as a shrink is. Deletes the
   * zvol's retention policy, and writes a `zvol-destroy` audit entry whenever the command ran.
   */
  destroy(poolId: string, body: DestroyZvolBody): Promise<void>;
}
