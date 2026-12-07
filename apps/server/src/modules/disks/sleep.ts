import type { DiskRow } from "@notlost/core";
import { toDiskError } from "./errors.ts";
import type { OperationEnv } from "./operations.ts";
import { findDisk } from "./recognition.ts";
import { DiskError } from "./types.ts";
import { depth } from "./wake.ts";
import type { SleepStep } from "@notlost/contracts";

export interface SleepEnv extends OperationEnv {
  readonly step: (step: SleepStep) => void;
}

/**
 * Puts a disk to sleep (devices 0002): unmount its datasets, export the pool, unbind the device and check it is
 * unbound. A failure before the unbind leaves the disk bound and awake as `export-failed`.
 */
export async function performSleep(env: SleepEnv, disk: DiskRow): Promise<void> {
  const { helper } = env;
  const { pools } = await helper.call("zpool.listImported", {});
  const pool = pools.find((candidate) => candidate.guid === disk.poolGuid);
  if (pool !== undefined) {
    try {
      env.step("unmounting");
      const { datasets } = await helper.call("zfs.listDatasets", { pool: pool.name });
      const mounted = datasets.filter((dataset) => dataset.mounted).toSorted((a, b) => depth(b.name) - depth(a.name));
      for (const dataset of mounted) await env.mutate(() => helper.call("zfs.unmount", { dataset: dataset.name }));
      env.step("exporting");
      await env.mutate(() => helper.call("zpool.export", { pool: pool.name }));
    } catch (error) {
      const failure = toDiskError(error);
      if (failure.code === "helper-unavailable") throw failure;
      throw new DiskError("export-failed", failure.message, { cause: error });
    }
  }
  env.step("powering-down");
  const { devices } = await helper.call("usb.list", {});
  const found = findDisk(disk, devices);
  if (found.kind !== "found") return;
  await env.mutate(() => helper.call("usb.unbind", { busId: found.busId }));
  const { status } = await helper.call("usb.status", { busId: found.busId });
  if (status === "bound") throw new DiskError("failed", "The disk is still powered on after it was unbound.");
}
