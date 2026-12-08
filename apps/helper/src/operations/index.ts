import type { HelperContext } from "../context.ts";
import type { HandlerMap } from "../types.ts";
import { confirmationHandlers } from "./confirmation.ts";
import { datasetHandlers } from "./dataset.ts";
import { diskHandlers } from "./disk.ts";
import { filesHandlers } from "./files.ts";
import { mirrorHandlers } from "./mirror.ts";
import { poolAdditionHandlers } from "./poolAddition.ts";
import { preparationHandlers } from "./preparation.ts";
import { rsyncHandlers } from "./rsync.ts";
import { secretsHandlers } from "./secrets.ts";
import { smbHandlers } from "./smb.ts";
import { statusHandlers } from "./status.ts";
import { usbHandlers } from "./usb.ts";
import { zfsHandlers } from "./zfs.ts";
import { zvolHandlers } from "./zvol.ts";

/** Every allow-listed operation with its handler. A name missing here fails the type check. */
export function createHandlers(context: HelperContext): HandlerMap {
  return {
    ...statusHandlers(context),
    ...usbHandlers(context),
    ...diskHandlers(context),
    ...preparationHandlers(context),
    ...poolAdditionHandlers(context),
    ...mirrorHandlers(context),
    ...zfsHandlers(context),
    ...datasetHandlers(context),
    ...zvolHandlers(context),
    ...confirmationHandlers(context),
    ...smbHandlers(context),
    ...rsyncHandlers(context),
    ...filesHandlers(context),
    ...secretsHandlers(context),
  };
}
