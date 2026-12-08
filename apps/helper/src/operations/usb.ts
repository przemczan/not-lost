import type { UsbDisk } from "@notlost/host";
import type { HelperContext } from "../context.ts";
import { busy, notFound } from "../failure.ts";
import { usbLockKey } from "../locks.ts";
import type { Handlers } from "../types.ts";

export function usbHandlers(context: HelperContext): Handlers<"usb.list" | "usb.status" | "usb.bind" | "usb.unbind" | "usb.spinDown"> {
  const { ports, guard, locks } = context;

  // Pulling or stopping a disk whose pool is still imported suspends the pool and loses its writes in flight; the server
  // exports first, so this only refuses a call sent out of order or to the wrong device, such as a twin without a serial.
  async function refuseWhilePoolImported(device: UsbDisk): Promise<void> {
    const pools = await ports.fileSystem.listImportedPools();
    const held = pools.find((pool) => pool.devices.some((name) => device.blockDevices.includes(name)));
    if (held !== undefined) throw busy(`USB device ${device.busId} holds pool ${held.name}, which is still imported.`);
  }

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
      const device = await guard.knownUsbDevice(busId);
      await locks.run(usbLockKey(busId), async () => {
        await refuseWhilePoolImported(device);
        await ports.usb.unbind(busId);
      });
      return {};
    },

    // The block devices come from the helper's own USB lookup, so the standby reaches this one disk only, never a path
    // a caller chose.
    "usb.spinDown": async ({ busId }) => {
      const device = await guard.knownUsbDevice(busId);
      await locks.run(usbLockKey(busId), async () => {
        await refuseWhilePoolImported(device);
        if (device.blockDevices.length === 0) throw notFound(`USB device ${busId} has no block device to spin down.`);
        for (const blockDevice of device.blockDevices) await ports.usb.spinDown(blockDevice);
      });
      return {};
    },
  };
}
