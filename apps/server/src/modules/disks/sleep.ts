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

/** How a sleep that reached the unbind went: `spinDownFailure` says why the disk may still be spinning, if it may. */
export interface SleepOutcome {
  readonly spinDownFailure: string | null;
}

/**
 * Puts a disk to sleep (devices 0002): unmount its datasets, export the pool, spin the disk down when its setting says
 * so, unbind the device and check it is unbound. A failure before the spin-down leaves the disk bound and awake as
 * `export-failed`. A failed spin-down never keeps the disk awake: the unbind still runs and the outcome says why.
 */
export async function performSleep(env: SleepEnv, disk: DiskRow): Promise<SleepOutcome> {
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
  const { devices } = await helper.call("usb.list", {});
  const found = findDisk(disk, devices);
  if (found.kind !== "found") {
    env.step("powering-down");
    return { spinDownFailure: null };
  }
  const spinDownFailure = disk.spinDownOnSleep ? await spinDown(env, found.busId) : null;
  env.step("powering-down");
  await env.mutate(() => helper.call("usb.unbind", { busId: found.busId }));
  const { status } = await helper.call("usb.status", { busId: found.busId });
  if (status === "bound") throw new DiskError("failed", "The disk is still powered on after it was unbound.");
  return { spinDownFailure };
}

/** Sends the disk the standby command. Returns why it failed, or null; only a helper that can't be reached throws. */
async function spinDown(env: SleepEnv, busId: string): Promise<string | null> {
  env.step("spinning-down");
  try {
    await env.mutate(() => env.helper.call("usb.spinDown", { busId }));
    return null;
  } catch (error) {
    const failure = toDiskError(error);
    if (failure.code === "helper-unavailable") throw failure;
    return failure.message;
  }
}
