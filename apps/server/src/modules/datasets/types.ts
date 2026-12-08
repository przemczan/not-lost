import type {
  CreateDatasetBody,
  DatasetErrorCode,
  DatasetPropertiesResponse,
  DatasetPropertyName,
  DestroyDatasetBody,
  RenameDatasetBody,
  SetDatasetPropertiesBody,
} from "@notlost/contracts";

/** Why a dataset change failed: one of the API's codes, or the helper out of reach (503). */
export type DatasetServiceErrorCode = DatasetErrorCode | "helper-unavailable";

export class DatasetError extends Error {
  override name = "DatasetError";
  readonly code: DatasetServiceErrorCode;
  /** The property a property change was refused or failed for, so the drawer shows it on its field (devices 0009). */
  readonly property: DatasetPropertyName | undefined;

  constructor(code: DatasetServiceErrorCode, message: string, options?: ErrorOptions & { property?: DatasetPropertyName | undefined }) {
    super(message, options);
    this.code = code;
    this.property = options?.property;
  }
}

/**
 * Creating, renaming and destroying a Pool's datasets (devices 0008), and reading and changing their properties
 * (devices 0009). Each needs the Pool imported, touches its hand lease and runs on the Pool's operation queue. Throws
 * `DatasetError`.
 */
export interface DatasetService {
  /** A filesystem with the properties given and every other one inherited. */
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
  /** A dataset's or zvol's properties, with the compression algorithms offered and the sync jobs copying into it. */
  getProperties(poolId: string, dataset: string): Promise<DatasetPropertiesResponse>;
  /**
   * Sends only the changes, then answers the properties read again. A mountpoint or read-only change is refused while
   * a run copies into the Pool, and a mountpoint change while a browse session is open, unless `endBrowsing`. No
   * confirmation and no audit entry; sync jobs, retention policies and queued runs never change.
   */
  setProperties(poolId: string, body: SetDatasetPropertiesBody): Promise<DatasetPropertiesResponse>;
}
