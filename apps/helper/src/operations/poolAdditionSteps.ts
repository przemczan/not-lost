import type { DestroyedPool } from "@notlost/contracts";
import type { DiskLayout, Partition } from "@notlost/host";
import type { HelperContext } from "../context.ts";
import { notAllowed, notFound } from "../failure.ts";
import type { DiskTarget } from "../guards/diskTarget.ts";
import { partitionSpaceProblem } from "../guards/poolSpaces.ts";
import type { ConfirmedSteps } from "./confirmation.ts";
import { diskName } from "./preparationSteps.ts";

/**
 * The confirmed step of Add a pool (platform 0017), clearing a destroyed pool's label, apart from the operation's
 * handler so `confirmation.ts` lists it without an import cycle.
 */

/** What the checks read of a request: the stored Disk by bus id and its Partition by number. */
export interface PartitionClearRequest {
  readonly target: string;
  readonly partition: number;
}

/** A Partition whose only signature is the label of a destroyed pool no one knows. */
export interface CheckedPartitionClear {
  readonly disk: DiskTarget;
  readonly layout: DiskLayout;
  readonly partition: Partition;
  readonly oldPool: DestroyedPool;
}

/**
 * The confirmation's target: the bus id and the Partition's number, so a confirmation of one Partition can't clear
 * another (`confirmation-mismatch`).
 */
export function partitionClearTarget(busId: string, partition: number): string {
  return `${busId}#${partition}`;
}

/**
 * The read checks of a stored Disk (USB, no system pool, stored), then the Partition (`NotFound`), which must hold only
 * the label of a destroyed pool whose GUID no imported, importable or stored pool has (`partition-not-free`). Not
 * the in-use check: the Disk's pools are still imported when the user confirms. The handler runs that one first.
 */
export async function checkPartitionClear(
  context: HelperContext,
  { target, partition }: PartitionClearRequest,
): Promise<CheckedPartitionClear> {
  const { diskTargets, ports } = context;
  const disk = await diskTargets.storedDiskForRead(target);
  const layout = await ports.diskPreparation.readLayout(disk.disk);
  const found = layout.partitions.find((candidate) => candidate.number === partition);
  if (found === undefined) throw notFound(`USB device ${target} has no partition ${partition}.`);
  const space = await diskTargets.partitionSpace(disk, layout, found);
  if (space.kind !== "destroyed-pool") {
    throw notAllowed(`Partition ${partition} of USB device ${target} ${partitionSpaceProblem(space)}.`, "partition-not-free");
  }
  return { disk, layout, partition: found, oldPool: space.oldPool };
}

/**
 * `partition.clearDestroyedPool`: the checks above, no dry run (they tell all there is), and the old pool's name as
 * its label has it as the phrase. A Partition rewritten or a label changed since makes the confirmation stale.
 */
export const partitionClearSteps: ConfirmedSteps<PartitionClearRequest, CheckedPartitionClear, null> = {
  check: checkPartitionClear,
  dryRun: async () => null,
  phrase: ({ oldPool }) => oldPool.name,
  preview: ({ disk: { device }, partition: { number, uuid, sizeBytes }, oldPool }) => ({
    operation: "partition.clearDestroyedPool",
    busId: device.busId,
    fingerprint: device.fingerprint,
    disk: diskName(device),
    partition: { number, uuid, sizeBytes },
    oldPool,
  }),
  identity: ({ disk: { device }, partition, oldPool }) => ({
    target: `${device.fingerprint}:${partition.uuid}`,
    goes: [`pool ${oldPool.guid}`],
  }),
};
