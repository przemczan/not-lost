import { busy } from "./failure.ts";

/**
 * Per-target locks for mutating operations (the second line of defence behind the server's queue).
 * A second operation on a held target gets `Busy`; nothing waits, because queuing is the server's job.
 */
export class LockTable {
  private readonly held = new Set<string>();

  /** `pool:<guid>` or `usb:<busId>`. */
  async run<Result>(target: string, work: () => Promise<Result>): Promise<Result> {
    if (this.held.has(target)) throw busy(`${target} is busy with another operation.`);
    this.held.add(target);
    try {
      return await work();
    } finally {
      this.held.delete(target);
    }
  }

  isHeld(target: string): boolean {
    return this.held.has(target);
  }
}

export const poolLockKey = (guid: string): string => `pool:${guid}`;
export const usbLockKey = (busId: string): string => `usb:${busId}`;
