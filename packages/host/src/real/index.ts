import { RealRsyncPort } from "./rsync.ts";
import { RealSmartPort } from "./smart.ts";
import { RealSmbPort } from "./smb.ts";
import { RealUsbPort } from "./usb.ts";
import { RealZfsPort } from "./zfs.ts";
import { createCommandRunner, type CommandRunner } from "./runner.ts";
import type { RsyncPort } from "../ports/rsync.ts";
import type { SmartPort } from "../ports/smart.ts";
import type { SmbPort } from "../ports/smb.ts";
import type { UsbPort } from "../ports/usb.ts";
import type { ZfsPort } from "../ports/zfs.ts";

export { createCommandRunner, runChecked, FIXED_PATH } from "./runner.ts";
export type { CommandOptions, CommandResult, CommandRunner, RunnerOptions, StreamHandle, StreamLine, StreamOptions } from "./runner.ts";
export * from "./timeouts.ts";
export { RealUsbPort, type RealUsbPortOptions } from "./usb.ts";
export { RealZfsPort, type RealZfsPortOptions } from "./zfs.ts";
export { RealSmbPort, mountArgv, type RealSmbPortOptions } from "./smb.ts";
export { RealRsyncPort, rsyncArgv } from "./rsync.ts";
export { RealSmartPort, type RealSmartPortOptions } from "./smart.ts";

export interface RealHost {
  readonly usb: UsbPort;
  readonly zfs: ZfsPort;
  readonly smb: SmbPort;
  readonly rsync: RsyncPort;
  readonly smart: SmartPort;
}

/** The real adapters on one runner. Only the helper calls this. */
export function createRealHost(runner: CommandRunner = createCommandRunner()): RealHost {
  return {
    usb: new RealUsbPort({ runner }),
    zfs: new RealZfsPort({ runner }),
    smb: new RealSmbPort({ runner }),
    rsync: new RealRsyncPort({ runner }),
    smart: new RealSmartPort({ runner }),
  };
}
