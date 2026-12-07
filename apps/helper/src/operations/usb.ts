import type { HelperContext } from "../context.ts";
import { usbLockKey } from "../locks.ts";
import type { Handlers } from "../types.ts";

export function usbHandlers(context: HelperContext): Handlers<"usb.list" | "usb.status" | "usb.bind" | "usb.unbind"> {
  const { ports, guard, locks } = context;
  return {
    "usb.list": async () => ({ devices: await ports.usb.listDisks() }),

    "usb.status": async ({ busId }) => {
      await guard.listedUsbDevice(busId);
      return { status: await ports.usb.status(busId) };
    },

    // An unknown device may be bound: that is how a new disk is added.
    "usb.bind": async ({ busId }) => {
      const device = await guard.listedUsbDevice(busId);
      await locks.run(usbLockKey(busId), async () => {
        await ports.usb.bind(busId);
        guard.noteBound(device);
      });
      return {};
    },

    "usb.unbind": async ({ busId }) => {
      await guard.knownUsbDevice(busId);
      await locks.run(usbLockKey(busId), () => ports.usb.unbind(busId));
      return {};
    },
  };
}
