import type { HelperContext } from "../context.ts";
import { busy } from "../failure.ts";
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

    // Pulling a disk whose pool is still imported suspends the pool and loses its writes in flight; the server exports
    // first, so this only refuses an unbind sent out of order or to the wrong device, such as a twin without a serial.
    "usb.unbind": async ({ busId }) => {
      const device = await guard.knownUsbDevice(busId);
      await locks.run(usbLockKey(busId), async () => {
        const pools = await ports.zfs.listImportedPools();
        const held = pools.find((pool) => pool.devices.some((name) => device.blockDevices.includes(name)));
        if (held !== undefined) throw busy(`USB device ${busId} holds pool ${held.name}, which is still imported.`);
        await ports.usb.unbind(busId);
      });
      return {};
    },
  };
}
