import { chmod, mkdir, rmdir } from "node:fs/promises";
import path from "node:path";
import { decryptSecret } from "@notlost/core";
import type { HelperContext } from "../context.ts";
import { errorCode } from "../errno.ts";
import { busy, notAllowed, notFound } from "../failure.ts";
import type { Handlers } from "../types.ts";

/** `//server/share[/sub]`: no control characters, no leading dash, so mount.cifs reads it as an address. */
const UNC_PATTERN = /^\/\/[^/\s].*$/su;

const hasControlCharacter = (text: string): boolean =>
  Array.from(text).some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
  });

function assertUnc(address: string): void {
  if (!UNC_PATTERN.test(address) || hasControlCharacter(address) || address.startsWith("-"))
    throw notAllowed("The share address is not a //server/share address.");
}

/** The mount point of a mount the helper made. `NotAllowed` for any other id, whatever the mount table says. */
export function resolveSmbMount(context: HelperContext, mountId: string): string {
  const mountPoint = context.smbMounts.get(mountId);
  if (mountPoint === undefined) throw notAllowed("That is not a mount the helper made.");
  return mountPoint;
}

const lockKey = (mountId: string): string => `smb:${mountId}`;

async function createMountPoint(context: HelperContext, mountPoint: string): Promise<void> {
  await mkdir(context.mountRoot, { recursive: true, mode: 0o700 });
  try {
    await mkdir(mountPoint, { mode: 0o700 });
  } catch (error) {
    if (errorCode(error) === "EEXIST") throw busy("The mount point already exists.");
    throw error;
  }
  // mkdir's mode is cut by the umask.
  await chmod(mountPoint, 0o700);
}

async function removeEmptyDirectory(directory: string): Promise<void> {
  await rmdir(directory).catch(() => undefined);
}

export function smbHandlers(context: HelperContext): Handlers<"smb.mount" | "smb.unmount" | "smb.isMounted"> {
  return {
    "smb.mount": ({ shareId, mountId }) =>
      context.locks.run(lockKey(mountId), async () => {
        const row = context.readShare(shareId);
        if (row === undefined) throw notFound("That share does not exist.");
        assertUnc(row.address);
        const mountPoint = path.join(context.mountRoot, mountId);
        if (context.smbMounts.has(mountId) || (await context.ports.smb.isMounted(mountPoint)))
          throw busy("That mount id is already mounted.");

        const password = decryptSecret(context.loadKey(), row.encryptedPassword, {
          id: row.id,
          address: row.address,
          username: row.username,
        });
        await createMountPoint(context, mountPoint);
        try {
          await context.ports.smb.mount({ unc: row.address, mountPoint, username: row.username, password });
        } catch (error) {
          await removeEmptyDirectory(mountPoint);
          throw error;
        }
        context.smbMounts.set(mountId, mountPoint);
        return { mountPoint };
      }),

    "smb.unmount": ({ mountId }) =>
      context.locks.run(lockKey(mountId), async () => {
        const mountPoint = resolveSmbMount(context, mountId);
        if (!(await context.ports.smb.isMounted(mountPoint))) {
          context.smbMounts.delete(mountId);
          await removeEmptyDirectory(mountPoint);
          throw notFound("That mount is not mounted any more.");
        }
        await context.ports.smb.unmount(mountPoint);
        context.smbMounts.delete(mountId);
        await removeEmptyDirectory(mountPoint);
        return {};
      }),

    "smb.isMounted": async ({ mountId }) => ({ mounted: await context.ports.smb.isMounted(resolveSmbMount(context, mountId)) }),
  };
}
