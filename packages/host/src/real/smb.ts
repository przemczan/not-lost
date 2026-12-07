import { readFile } from "node:fs/promises";
import { CommandFailed, SmbOperationFailed } from "../errors.ts";
import type { SmbMountRequest, SmbPort } from "../ports/smb.ts";
import { parseMountInfo } from "./parse/mountinfo.ts";
import { runChecked, type CommandRunner } from "./runner.ts";
import { SMB_MOUNT_TIMEOUT_MS, SMB_UNMOUNT_TIMEOUT_MS } from "./timeouts.ts";

export interface RealSmbPortOptions {
  readonly runner: CommandRunner;
  /** Tests point it at a fixture. */
  readonly mountInfoPath?: string;
}

function withoutTrailingSlash(mountPoint: string): string {
  return mountPoint.length > 1 ? mountPoint.replace(/\/+$/, "") : mountPoint;
}

/** `mount.cifs` exits 13 for a refused login and the kernel's errno text follows `mount error(n)`. */
function mountFailureReason(stderr: string): SmbOperationFailed["reason"] {
  if (/mount error\(13\)|permission denied/i.test(stderr)) return "authentication-failed";
  if (
    /mount error\((?:2|101|110|111|112|113)\)|host is down|no route to host|connection refused|unable to find suitable address/i.test(
      stderr,
    )
  ) {
    return "unreachable";
  }
  return "mount-failed";
}

export function mountArgv({ unc, mountPoint, domain }: SmbMountRequest): string[] {
  // `-o` is a comma-separated list: a comma in the domain would add mount options of its own.
  if (domain?.includes(",")) throw new TypeError("An SMB domain must not contain a comma");
  return ["mount.cifs", unc, mountPoint, "-o", domain ? `ro,domain=${domain}` : "ro"];
}

function withoutPassword(text: string, password: string): string {
  return password === "" ? text : text.replaceAll(password, "***");
}

export class RealSmbPort implements SmbPort {
  private readonly runner: CommandRunner;
  private readonly mountInfoPath: string;

  constructor({ runner, mountInfoPath = "/proc/self/mountinfo" }: RealSmbPortOptions) {
    this.runner = runner;
    this.mountInfoPath = mountInfoPath;
  }

  async mount(request: SmbMountRequest): Promise<void> {
    // mount.cifs would stack a second mount on the same point.
    if (await this.isMounted(request.mountPoint)) {
      throw new SmbOperationFailed("already-mounted", `${request.mountPoint} is already mounted`);
    }
    try {
      // mount.cifs reads the credentials from these variables, so they never reach argv, a file or `ps`.
      await runChecked(this.runner, mountArgv(request), {
        timeoutMs: SMB_MOUNT_TIMEOUT_MS,
        env: { USER: request.username, PASSWD: request.password },
      });
    } catch (error) {
      if (!(error instanceof CommandFailed)) throw error;
      const message = withoutPassword(error.stderr, request.password).trim() || `mount.cifs exited with ${error.exitCode}`;
      throw new SmbOperationFailed(mountFailureReason(error.stderr), message);
    }
  }

  async unmount(mountPoint: string): Promise<void> {
    try {
      await runChecked(this.runner, ["umount", mountPoint], { timeoutMs: SMB_UNMOUNT_TIMEOUT_MS });
    } catch (error) {
      if (!(error instanceof CommandFailed)) throw error;
      throw new SmbOperationFailed(/not mounted/i.test(error.stderr) ? "not-mounted" : "mount-failed", error.stderr.trim());
    }
  }

  async isMounted(mountPoint: string): Promise<boolean> {
    const wanted = withoutTrailingSlash(mountPoint);
    const entries = parseMountInfo(await readFile(this.mountInfoPath, "utf8"));
    return entries.some((entry) => entry.mountPoint === wanted);
  }
}
