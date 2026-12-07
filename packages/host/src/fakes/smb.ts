import { SmbOperationFailed } from "../errors.ts";
import type { SmbMountRequest, SmbPort } from "../ports/smb.ts";
import { FailureInjector } from "./failure.ts";

export interface FakeShare {
  readonly unc: string;
  readonly username: string;
  readonly password: string;
}

function normalise(mountPoint: string): string {
  return mountPoint.length > 1 ? mountPoint.replace(/\/+$/, "") : mountPoint;
}

export class FakeSmbPort implements SmbPort {
  readonly failures = new FailureInjector();
  private readonly shares = new Map<string, FakeShare>();
  private readonly mounts = new Map<string, string>();

  /** The server accepts these credentials for the share. A share not added is unreachable. */
  addShare(share: FakeShare): void {
    this.shares.set(share.unc, share);
  }

  /** The mount table, for tests: mount point to the share mounted there. */
  mountTable(): ReadonlyMap<string, string> {
    return this.mounts;
  }

  seedMount(mountPoint: string, unc = "//seeded/share"): void {
    this.mounts.set(normalise(mountPoint), unc);
  }

  async mount({ unc, mountPoint, username, password }: SmbMountRequest): Promise<void> {
    this.failures.check("mount");
    const target = normalise(mountPoint);
    const share = this.shares.get(unc);
    if (this.mounts.has(target)) throw new SmbOperationFailed("already-mounted", `${target} is already mounted`);
    if (share === undefined) throw new SmbOperationFailed("unreachable", `mount error(113): could not connect to ${unc}`);
    if (share.username !== username || share.password !== password) {
      throw new SmbOperationFailed("authentication-failed", "mount error(13): Permission denied");
    }
    this.mounts.set(target, unc);
    return;
  }

  async unmount(mountPoint: string): Promise<void> {
    this.failures.check("unmount");
    if (!this.mounts.delete(normalise(mountPoint))) {
      throw new SmbOperationFailed("not-mounted", `${mountPoint}: not mounted.`);
    }
    return;
  }

  async isMounted(mountPoint: string): Promise<boolean> {
    this.failures.check("isMounted");
    return this.mounts.has(normalise(mountPoint));
  }
}
