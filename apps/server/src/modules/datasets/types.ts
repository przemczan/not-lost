import type { CreateDatasetBody, DatasetErrorCode, DestroyDatasetBody, RenameDatasetBody } from "@notlost/contracts";

/** Why a dataset change failed: one of the API's codes, or the helper out of reach (503). */
export type DatasetServiceErrorCode = DatasetErrorCode | "helper-unavailable";

export class DatasetError extends Error {
  override name = "DatasetError";
  readonly code: DatasetServiceErrorCode;

  constructor(code: DatasetServiceErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
  }
}

/**
 * Creating, renaming and destroying a Pool's datasets (devices 0008). Each needs the Pool imported, touches its hand
 * lease and runs on the Pool's operation queue. Throws `DatasetError`.
 */
export interface DatasetService {
  /** A filesystem with every property inherited. */
  create(poolId: string, body: CreateDatasetBody): Promise<void>;
  /**
   * Inside the Pool; refused while a run copies into the Pool or a browse session is open, unless `endBrowsing`.
   * Moves the retention policies of the dataset and those below it; sync jobs keep their folder.
   */
  rename(poolId: string, body: RenameDatasetBody): Promise<void>;
  /**
   * `zfs destroy -r` after a typed confirmation; refused as a rename is. Deletes the retention policies of the dataset
   * and those below it, and writes a `dataset-destroy` audit entry whenever the command ran.
   */
  destroy(poolId: string, body: DestroyDatasetBody): Promise<void>;
}
