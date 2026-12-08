import type { WipedDisk, WipeGoes } from "@notlost/contracts";
import type { DiskLayout, UsbDisk } from "@notlost/host";
import type { ConfirmationIdentity } from "../confirmations.ts";
import type { HelperContext } from "../context.ts";
import { busy } from "../failure.ts";
import type { DiskTarget } from "../guards/diskTarget.ts";
import type { PoolTarget } from "../guards/poolTarget.ts";
import type { ConfirmedSteps, DestroyRequest } from "./confirmation.ts";

/**
 * The confirmed steps of the two destructive operations of Prepare a disk (platform 0016), apart from the operations'
 * handlers so `confirmation.ts` lists them without an import cycle.
 */

/** A wipe's plan: the disk's layout and what goes with it. */
export interface WipePlan {
  readonly layout: DiskLayout;
  readonly goes: WipeGoes;
}

/** The name a disk being prepared goes by: its model, else its USB product name, else (neither known) its bus id. */
export function diskName(device: UsbDisk): string {
  return [device.model, device.product].map((name) => name?.trim() ?? "").find((name) => name !== "") ?? device.busId;
}

/** The disk as the audit log records one without a `disks` row. */
export function wipedDisk({ device }: DiskTarget, { layout }: WipePlan): WipedDisk {
  return { busId: device.busId, fingerprint: device.fingerprint, model: device.model, sizeBytes: layout.sizeBytes };
}

/** The layout and the pools found on the disk: the imported and importable ones on it, and each ZFS member's label. */
async function readWipePlan(context: HelperContext, { disk }: DiskTarget): Promise<WipePlan> {
  const { diskPreparation, fileSystem } = context.ports;
  const [layout, imported, importable] = await Promise.all([
    diskPreparation.readLayout(disk),
    fileSystem.listImportedPools(),
    fileSystem.listImportablePools(),
  ]);
  const listed = [...imported, ...importable].filter((pool) => pool.devices.includes(disk)).map((pool) => pool.name);
  const labelled = layout.partitions.flatMap((partition) =>
    partition.fileSystem === "zfs_member" && partition.label !== null ? [partition.label] : [],
  );
  return {
    layout,
    goes: {
      partitions: layout.partitions.map(({ number, sizeBytes, fileSystem: found }) => ({ number, sizeBytes, fileSystem: found })),
      pools: [...new Set([...listed, ...labelled])].toSorted(),
    },
  };
}

/** The disk's fingerprint, and each partition by its unique id and each pool by name: a disk swapped or written since is stale. */
function wipeIdentity({ device }: DiskTarget, { layout, goes }: WipePlan): ConfirmationIdentity {
  return {
    target: device.fingerprint,
    goes: [
      ...layout.partitions.map((partition) => `partition ${partition.number} ${partition.uuid}`),
      ...goes.pools.map((pool) => `pool ${pool}`),
    ],
  };
}

/** `disk.wipe`: the wipe checks, the layout and pools found as the plan, and the disk's name as the phrase. */
export const diskWipeSteps: ConfirmedSteps<DestroyRequest, DiskTarget, WipePlan> = {
  check: (context, { target }) => context.diskTargets.diskForWipe(target),
  dryRun: readWipePlan,
  phrase: ({ device }) => diskName(device),
  preview: (checked, plan) => ({
    operation: "disk.wipe",
    ...wipedDisk(checked, plan),
    product: checked.device.product,
    goes: plan.goes,
  }),
  identity: wipeIdentity,
};

/** A pool destroy's plan: everything in the pool by full name, by kind. */
export interface PoolDestroyPlan {
  readonly datasets: readonly string[];
  readonly zvols: readonly string[];
  readonly snapshots: readonly string[];
}

/**
 * The pool-target checks, then `Busy` while a run or a file stream uses the pool (as `pool.export`), then
 * `target-in-use` when one of its datasets is mounted elsewhere than its own mountpoint or a zvol of it is in use.
 */
export async function checkPoolDestroy(context: HelperContext, name: string): Promise<PoolTarget> {
  const checked = await context.poolTargets.poolTarget(name);
  if (context.poolUse.isUsed(name)) throw busy(`Pool ${name} is in use.`);
  const datasets = await context.ports.fileSystem.listDatasets(name);
  const root = datasets.find((dataset) => dataset.name === name);
  if (root !== undefined) await context.datasetTargets.refuseTreeInUse({ pool: checked.pool, dataset: root, datasets });
  return checked;
}

async function readPoolDestroyPlan(context: HelperContext, { pool }: PoolTarget): Promise<PoolDestroyPlan> {
  const [datasets, snapshots] = await Promise.all([
    context.ports.fileSystem.listDatasets(pool.name),
    context.ports.zfs.listSnapshots(pool.name),
  ]);
  const named = (type: "filesystem" | "zvol") =>
    datasets
      .filter((dataset) => dataset.type === type)
      .map((dataset) => dataset.name)
      .toSorted();
  return { datasets: named("filesystem"), zvols: named("zvol"), snapshots: snapshots.map((snapshot) => snapshot.fullName).toSorted() };
}

/** `pool.destroy`: the pool checks, what is in the pool as the plan, and the pool's name as the phrase. */
export const poolDestroySteps: ConfirmedSteps<DestroyRequest, PoolTarget, PoolDestroyPlan> = {
  check: (context, { target }) => checkPoolDestroy(context, target),
  dryRun: readPoolDestroyPlan,
  phrase: ({ pool }) => pool.name,
  preview: ({ pool, devices }, plan) => ({
    operation: "pool.destroy",
    pool: pool.name,
    guid: pool.guid,
    sizeBytes: pool.sizeBytes,
    allocatedBytes: pool.allocatedBytes,
    disks: devices.map(diskName),
    datasets: plan.datasets.length,
    zvols: plan.zvols.length,
    snapshots: plan.snapshots.length,
  }),
  identity: ({ pool }, plan) => ({ target: pool.guid, goes: [...plan.datasets, ...plan.zvols, ...plan.snapshots] }),
};
