export interface SmbMountRequest {
  /** `//server/share` */
  readonly unc: string;
  readonly mountPoint: string;
  readonly username: string;
  readonly password: string;
  readonly domain?: string;
}

export interface SmbPort {
  /** Mounts the share read-only. Throws `SmbOperationFailed`. */
  mount(request: SmbMountRequest): Promise<void>;
  /** Throws `SmbOperationFailed` with reason `not-mounted` when nothing is mounted there. */
  unmount(mountPoint: string): Promise<void>;
  isMounted(mountPoint: string): Promise<boolean>;
}
