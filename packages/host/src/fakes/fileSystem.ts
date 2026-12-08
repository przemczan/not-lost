import { PoolInUseElsewhere } from "../errors.ts";
import {
  assertDeviceRef,
  type Dataset,
  type DeviceRef,
  type FileSystemPort,
  type ImportablePool,
  type ImportedPool,
} from "../ports/fileSystem.ts";
import { ZFS_PARTITION_TYPE } from "../ports/zfs.ts";
import { FailureInjector } from "./failure.ts";
import { failure, mountsOnImport, type FakeZfsState } from "./zfsState.ts";

/** The `FileSystemPort` view of a `FakeZfsHost`: pools, datasets and mounting. */
export class FakeFileSystem implements FileSystemPort {
  readonly failures = new FailureInjector();
  readonly partitionType = ZFS_PARTITION_TYPE;
  /** Each device whose labels were cleared, in order. */
  readonly clearedLabels: DeviceRef[] = [];
  private readonly state: FakeZfsState;

  constructor(state: FakeZfsState) {
    this.state = state;
  }

  async listImportablePools(): Promise<ImportablePool[]> {
    this.failures.check("listImportablePools");
    return [...this.state.pools.values()]
      .filter((pool) => !pool.imported)
      .map(({ name, guid, heldElsewhere, devices, layout, members }) => ({
        name,
        guid,
        state: "ONLINE",
        heldElsewhere,
        devices,
        layout,
        members: [...members],
      }));
  }
  async listImportedPools(): Promise<ImportedPool[]> {
    this.failures.check("listImportedPools");
    return [...this.state.pools.values()]
      .filter((pool) => pool.imported)
      .map(({ name, guid, devices, layout, members }) => ({
        name,
        guid,
        devices,
        layout,
        members: [...members],
        sizeBytes: 1 << 30,
        allocatedBytes: 1 << 20,
        freeBytes: (1 << 30) - (1 << 20),
        health: "ONLINE",
      }));
  }
  async importPool(guid: string, { force = false }: { readonly force?: boolean } = {}): Promise<void> {
    this.failures.check("importPool");
    const pool = [...this.state.pools.values()].find((candidate) => candidate.guid === guid && !candidate.imported);
    if (!pool) throw failure("not-found", `cannot import '${guid}': no such pool available`);
    if (pool.heldElsewhere && !force) {
      throw new PoolInUseElsewhere(`cannot import '${pool.name}': pool was previously in use from another system.`);
    }
    pool.heldElsewhere = false;
    pool.imported = true;
    for (const dataset of pool.datasets.values()) dataset.mounted = mountsOnImport(dataset);
  }
  async exportPool(name: string): Promise<void> {
    this.failures.check("exportPool");
    const pool = this.state.requireImportedPool(name);
    for (const dataset of pool.datasets.values()) dataset.mounted = false;
    pool.imported = false;
  }
  async listDatasets(name: string): Promise<Dataset[]> {
    this.failures.check("listDatasets");
    const pool = this.state.requireImportedPool(name);
    return [...pool.datasets]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([datasetName, dataset]) => ({
        name: datasetName,
        type: dataset.type,
        mounted: dataset.mounted,
        mountpoint: dataset.mountpoint,
        canMount: dataset.canMount,
        encrypted: dataset.encrypted,
      }));
  }
  async mountDataset(name: string): Promise<void> {
    this.failures.check("mountDataset");
    const dataset = this.state.findDataset(name);
    if (dataset === undefined) throw failure("not-found", `cannot open '${name}': dataset does not exist`);
    if (dataset.type === "zvol") throw failure("unknown", `cannot mount '${name}': operation not applicable to datasets of this type`);
    if (dataset.canMount === "off") throw failure("unknown", `cannot mount '${name}': 'canmount' property is set to 'off'`);
    if (dataset.mounted) throw failure("unknown", `cannot mount '${name}': filesystem already mounted`);
    dataset.mounted = true;
  }
  async unmountDataset(name: string): Promise<void> {
    this.failures.check("unmountDataset");
    const dataset = this.state.findDataset(name);
    if (dataset === undefined) throw failure("not-found", `cannot open '${name}': dataset does not exist`);
    if (!dataset.mounted) throw failure("unknown", `cannot unmount '${name}': not currently mounted`);
    dataset.mounted = false;
  }

  async clearLabels(device: DeviceRef): Promise<void> {
    assertDeviceRef(device);
    this.failures.check("clearLabels");
    this.clearedLabels.push(device);
  }
}
