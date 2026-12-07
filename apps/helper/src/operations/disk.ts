import type { HelperContext } from "../context.ts";
import { notFound } from "../failure.ts";
import { usbLockKey } from "../locks.ts";
import type { Handlers } from "../types.ts";

export function diskHandlers(context: HelperContext): Handlers<"disk.readHealth"> {
  const { ports, guard, locks } = context;
  return {
    // Like usb.spinDown, the block device comes from the helper's own USB lookup, never a path a caller chose. A USB disk
    // has one block device; smartctl reads it and changes nothing on the disk.
    "disk.readHealth": async ({ busId }) => {
      const device = await guard.knownUsbDevice(busId);
      return locks.run(usbLockKey(busId), async () => {
        const [blockDevice] = device.blockDevices;
        if (blockDevice === undefined) throw notFound(`USB device ${busId} has no block device to read.`);
        return ports.smart.read(blockDevice);
      });
    },
  };
}
