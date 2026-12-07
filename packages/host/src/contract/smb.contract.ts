import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SmbOperationFailed } from "../errors.ts";
import type { SmbPort } from "../ports/smb.ts";

export interface SmbHarness {
  readonly port: SmbPort;
  /** Makes `mountPoint` appear in the mount table, as a mount by someone else would. */
  seedMount(mountPoint: string): Promise<void>;
  /** The server behind `unc` accepts these credentials. Present only when mounts can happen. */
  readonly canMount: boolean;
  addShare(share: { unc: string; username: string; password: string }): void;
  cleanup(): Promise<void>;
}

export function describeSmbContract(name: string, makeHarness: () => Promise<SmbHarness>): void {
  describe(`SmbPort contract: ${name}`, () => {
    let harness: SmbHarness;
    beforeEach(async () => {
      harness = await makeHarness();
    });
    afterEach(async () => {
      await harness.cleanup();
    });

    it("tells a mounted path from one that is not", async () => {
      await harness.seedMount("/mnt/share");
      expect(await harness.port.isMounted("/mnt/share")).toBe(true);
      expect(await harness.port.isMounted("/mnt/share/")).toBe(true);
      expect(await harness.port.isMounted("/mnt/other")).toBe(false);
      expect(await harness.port.isMounted("/mnt")).toBe(false);
    });

    it("reads a mount point with a space in it", async () => {
      await harness.seedMount("/mnt/my share");
      expect(await harness.port.isMounted("/mnt/my share")).toBe(true);
    });

    const request = { unc: "//nas/photos", mountPoint: "/mnt/photos", username: "alice", password: "s3cret" };

    it("mounts with the right credentials and unmounts again", async ({ skip }) => {
      skip(!harness.canMount);
      harness.addShare({ unc: request.unc, username: "alice", password: "s3cret" });
      await harness.port.mount(request);
      expect(await harness.port.isMounted(request.mountPoint)).toBe(true);
      await harness.port.unmount(request.mountPoint);
      expect(await harness.port.isMounted(request.mountPoint)).toBe(false);
    });

    it("refuses a wrong password, an unknown share and a second mount on the same point", async ({ skip }) => {
      skip(!harness.canMount);
      harness.addShare({ unc: request.unc, username: "alice", password: "s3cret" });
      await expect(harness.port.mount({ ...request, password: "wrong" })).rejects.toMatchObject({ reason: "authentication-failed" });
      await expect(harness.port.mount({ ...request, unc: "//nas/missing" })).rejects.toMatchObject({ reason: "unreachable" });
      await harness.port.mount(request);
      await expect(harness.port.mount(request)).rejects.toMatchObject({ reason: "already-mounted" });
    });

    it("fails to unmount what is not mounted", async ({ skip }) => {
      skip(!harness.canMount);
      const failure = harness.port.unmount("/mnt/nothing");
      await expect(failure).rejects.toBeInstanceOf(SmbOperationFailed);
      await expect(failure).rejects.toMatchObject({ reason: "not-mounted" });
    });
  });
}
