import { getDisk, getHealth, recordHealth } from "@notlost/core";
import type { DevicesCore } from "./devices-core.ts";
import { performHealthRead } from "./health-read.ts";
import { poolsOfDisk } from "./links.ts";
import { diskKey } from "./operation-queue.ts";

/** The Disks' SMART reads (devices 0005), each through its Disk's queue (devices 0007). */
export class HealthReads {
  readonly #core: DevicesCore;
  /** The Disks whose read is queued or running, so a refresh never queues a second one. */
  readonly #reading = new Set<string>();

  constructor(core: DevicesCore) {
    this.#core = core;
  }

  /** While a Disk stays awake, its health is read again once the last read is `healthRefreshMs` old. */
  refresh(diskId: string): void {
    const core = this.#core;
    // A wake or a sleep in progress: the wake reads the health itself when it is done.
    if (core.progress.has(diskId)) return;
    const health = getHealth(core.db, diskId);
    const stale = health === null || core.clock().getTime() - Date.parse(health.readAt) >= core.timings.healthRefreshMs;
    if (stale) this.read(diskId);
  }

  /**
   * Queues a SMART read on the Disk's operation queue, behind whatever runs now, so it never races a wake or a sleep;
   * it reads only a Disk that is bound with one of its Pools imported. Nothing waits on it and it never fails: a read
   * that gives no report is saved as `unknown`. A second read while one is queued or running is not queued.
   */
  read(diskId: string): void {
    const core = this.#core;
    if (core.closed || this.#reading.has(diskId)) return;
    this.#reading.add(diskId);
    void core.queue
      .run(diskKey(diskId), async () => {
        const disk = getDisk(core.db, diskId);
        if (disk === undefined || core.closed) return;
        const poolGuids = poolsOfDisk(core.db, diskId).map((pool) => pool.guid);
        const health = await performHealthRead(core.env, disk, poolGuids);
        if (health === null || core.closed || getDisk(core.db, diskId) === undefined) return;
        recordHealth(core.db, diskId, health);
        core.emitDisk(diskId);
      })
      .catch(() => undefined)
      .finally(() => {
        this.#reading.delete(diskId);
      });
  }
}
