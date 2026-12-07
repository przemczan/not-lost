import { mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encryptSecret } from "@notlost/core";
import { toHelperFailure } from "../failure.ts";
import { createTestHost, type TestHost } from "../testing/context.ts";
import { resolveSmbMount, smbHandlers } from "./smb.ts";
import { secretsHandlers } from "./secrets.ts";

const SHARE_ID = "11111111-1111-4111-8111-111111111111";
const MOUNT_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_MOUNT_ID = "33333333-3333-4333-8333-333333333333";
const ADDRESS = "//nas/media";
const USERNAME = "alice";
const PASSWORD = "correct horse battery staple";
const signal = new AbortController().signal;
const call = { signal };
const directories: string[] = [];

function host(withoutKey = false): TestHost {
  const tmpDir = mkdtempSync(join(process.env["TMPDIR"] ?? tmpdir(), "smb-"));
  directories.push(tmpDir);
  return createTestHost({ tmpDir, withoutKey });
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function readyHost(): TestHost {
  const testHost = host();
  testHost.seedShare({ id: SHARE_ID, address: ADDRESS, username: USERNAME, password: PASSWORD });
  testHost.fakes.smb.addShare({ unc: ADDRESS, username: USERNAME, password: PASSWORD });
  return testHost;
}

const failureOf = async (work: Promise<unknown>) =>
  toHelperFailure(
    await work.then(
      () => undefined,
      (error: unknown) => error,
    ),
  );

describe("smb.mount", () => {
  it("mounts at <mountRoot>/<mountId> with mode 0700 and records it", async () => {
    const { context, mountRoot, fakes } = readyHost();
    const result = await smbHandlers(context)["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call);
    expect(result).toEqual({ mountPoint: join(mountRoot, MOUNT_ID) });
    expect(statSync(result.mountPoint).mode & 0o777).toBe(0o700);
    expect(fakes.smb.mountTable().get(result.mountPoint)).toBe(ADDRESS);
    expect(resolveSmbMount(context, MOUNT_ID)).toBe(result.mountPoint);
  });

  it("mounts with a ciphertext made by secrets.encrypt", async () => {
    const testHost = host();
    const { ciphertext } = await secretsHandlers(testHost.context)["secrets.encrypt"](
      { shareId: SHARE_ID, address: ADDRESS, username: USERNAME, plaintext: PASSWORD },
      call,
    );
    // The share row holds exactly the ciphertext the helper returned.
    const context = {
      ...testHost.context,
      readShare: () => ({ id: SHARE_ID, address: ADDRESS, username: USERNAME, encryptedPassword: ciphertext }),
    };
    testHost.fakes.smb.addShare({ unc: ADDRESS, username: USERNAME, password: PASSWORD });
    const { mountPoint } = await smbHandlers(context)["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call);
    expect(testHost.fakes.smb.mountTable().has(mountPoint)).toBe(true);
  });

  it("refuses a share that does not exist", async () => {
    const { context } = readyHost();
    const failure = await failureOf(
      smbHandlers(context)["smb.mount"]({ shareId: "44444444-4444-4444-8444-444444444444", mountId: MOUNT_ID }, call),
    );
    expect(failure.code).toBe("NotFound");
  });

  it("refuses a second mount with the same id", async () => {
    const { context } = readyHost();
    const handlers = smbHandlers(context);
    await handlers["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call);
    expect((await failureOf(handlers["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call))).code).toBe("Busy");
  });

  it("refuses when the port already shows the mount point mounted", async () => {
    const { context, fakes, mountRoot } = readyHost();
    fakes.smb.seedMount(join(mountRoot, MOUNT_ID));
    expect((await failureOf(smbHandlers(context)["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call))).code).toBe("Busy");
  });

  it("refuses a row whose address or username changed, as SecretKeyUnavailable", async () => {
    for (const changed of [
      { address: "//other/media", username: USERNAME },
      { address: ADDRESS, username: "bob" },
    ]) {
      const testHost = host();
      const encryptedPassword = encryptSecret(testHost.key, PASSWORD, { id: SHARE_ID, address: ADDRESS, username: USERNAME });
      const context = { ...testHost.context, readShare: () => ({ id: SHARE_ID, ...changed, encryptedPassword }) };
      testHost.fakes.smb.addShare({ unc: changed.address, username: changed.username, password: PASSWORD });
      expect((await failureOf(smbHandlers(context)["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call))).code).toBe(
        "SecretKeyUnavailable",
      );
      expect(testHost.fakes.smb.mountTable().size).toBe(0);
      expect(existsSync(join(testHost.mountRoot, MOUNT_ID))).toBe(false);
    }
  });

  it("does not let a colon move between address and username", async () => {
    const testHost = host();
    const encrypted = encryptSecret(testHost.key, PASSWORD, { id: SHARE_ID, address: "//a:b", username: "c" });
    const context = {
      ...testHost.context,
      readShare: () => ({ id: SHARE_ID, address: "//a", username: "b:c", encryptedPassword: encrypted }),
    };
    testHost.fakes.smb.addShare({ unc: "//a", username: "b:c", password: PASSWORD });
    expect((await failureOf(smbHandlers(context)["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call))).code).toBe(
      "SecretKeyUnavailable",
    );
  });

  it("answers SecretKeyUnavailable without a key file", async () => {
    const testHost = host(true);
    testHost.seedShare({ id: SHARE_ID, address: ADDRESS, username: USERNAME, password: PASSWORD });
    testHost.fakes.smb.addShare({ unc: ADDRESS, username: USERNAME, password: PASSWORD });
    expect((await failureOf(smbHandlers(testHost.context)["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call))).code).toBe(
      "SecretKeyUnavailable",
    );
    expect(existsSync(join(testHost.mountRoot, MOUNT_ID))).toBe(false);
  });

  it("refuses an address that is not a UNC path", async () => {
    for (const address of ["-o//x/y", "nas/media", "//", "//nas/me\ndia", "///x"]) {
      const testHost = host();
      testHost.seedShare({ id: SHARE_ID, address, username: USERNAME, password: PASSWORD });
      expect((await failureOf(smbHandlers(testHost.context)["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call))).code).toBe(
        "NotAllowed",
      );
    }
  });

  it("removes the directory again when the mount fails", async () => {
    const testHost = host();
    testHost.seedShare({ id: SHARE_ID, address: ADDRESS, username: USERNAME, password: PASSWORD });
    testHost.fakes.smb.addShare({ unc: ADDRESS, username: USERNAME, password: "wrong" });
    const failure = await failureOf(smbHandlers(testHost.context)["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call));
    expect(failure.code).toBe("CommandFailed");
    expect(existsSync(join(testHost.mountRoot, MOUNT_ID))).toBe(false);
    expect(testHost.context.smbMounts.size).toBe(0);
  });

  it("creates a missing mount root with mode 0700", async () => {
    const testHost = readyHost();
    rmSync(testHost.mountRoot, { recursive: true });
    await smbHandlers(testHost.context)["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call);
    expect(statSync(testHost.mountRoot).mode & 0o777).toBe(0o700);
  });
});

describe("smb.unmount and smb.isMounted", () => {
  it("unmounts a mount the helper made and removes its directory", async () => {
    const { context, fakes, mountRoot } = readyHost();
    const handlers = smbHandlers(context);
    await handlers["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call);
    expect(await handlers["smb.isMounted"]({ mountId: MOUNT_ID }, call)).toEqual({ mounted: true });
    expect(await handlers["smb.unmount"]({ mountId: MOUNT_ID }, call)).toEqual({});
    expect(fakes.smb.mountTable().size).toBe(0);
    expect(existsSync(join(mountRoot, MOUNT_ID))).toBe(false);
    expect((await failureOf(handlers["smb.isMounted"]({ mountId: MOUNT_ID }, call))).code).toBe("NotAllowed");
  });

  it("refuses a mount id the helper did not make, even when the port has a mount there", async () => {
    const { context, fakes, mountRoot } = readyHost();
    fakes.smb.seedMount(join(mountRoot, OTHER_MOUNT_ID));
    const handlers = smbHandlers(context);
    expect((await failureOf(handlers["smb.unmount"]({ mountId: OTHER_MOUNT_ID }, call))).code).toBe("NotAllowed");
    expect((await failureOf(handlers["smb.isMounted"]({ mountId: OTHER_MOUNT_ID }, call))).code).toBe("NotAllowed");
    expect(fakes.smb.mountTable().size).toBe(1);
  });

  it("forgets a mount that vanished and answers NotFound", async () => {
    const { context, fakes } = readyHost();
    const handlers = smbHandlers(context);
    const { mountPoint } = await handlers["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call);
    await fakes.smb.unmount(mountPoint);
    expect((await failureOf(handlers["smb.unmount"]({ mountId: MOUNT_ID }, call))).code).toBe("NotFound");
    expect(context.smbMounts.has(MOUNT_ID)).toBe(false);
    expect(existsSync(mountPoint)).toBe(false);
  });
});

describe("secrecy", () => {
  it("never shows the password except in the one mount request", async () => {
    const testHost = host();
    const { fakes, context, logger } = testHost;
    const seen: string[] = [];
    const smbPort = fakes.smb;
    const originalMount = smbPort.mount.bind(smbPort);
    const calls: Record<string, unknown>[] = [];
    smbPort.mount = async (request) => {
      calls.push({ method: "mount", request });
      return originalMount(request);
    };
    const originalUnmount = smbPort.unmount.bind(smbPort);
    smbPort.unmount = async (mountPoint) => {
      calls.push({ method: "unmount", mountPoint });
      return originalUnmount(mountPoint);
    };
    const originalIsMounted = smbPort.isMounted.bind(smbPort);
    smbPort.isMounted = async (mountPoint) => {
      calls.push({ method: "isMounted", mountPoint });
      return originalIsMounted(mountPoint);
    };

    const { ciphertext } = await secretsHandlers(context)["secrets.encrypt"](
      { shareId: SHARE_ID, address: ADDRESS, username: USERNAME, plaintext: PASSWORD },
      call,
    );
    seen.push(JSON.stringify({ ciphertext }));
    testHost.seedShare({ id: SHARE_ID, address: ADDRESS, username: USERNAME, password: PASSWORD });
    smbPort.addShare({ unc: ADDRESS, username: USERNAME, password: PASSWORD });
    const handlers = smbHandlers(context);
    seen.push(JSON.stringify(await handlers["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call)));
    seen.push(JSON.stringify(await handlers["smb.isMounted"]({ mountId: MOUNT_ID }, call)));
    for (const failing of [
      handlers["smb.mount"]({ shareId: SHARE_ID, mountId: MOUNT_ID }, call),
      handlers["smb.unmount"]({ mountId: OTHER_MOUNT_ID }, call),
    ]) {
      seen.push(
        await failing.then(
          () => "",
          (error: unknown) => (error instanceof Error ? error.message : ""),
        ),
      );
    }
    seen.push(JSON.stringify(await handlers["smb.unmount"]({ mountId: MOUNT_ID }, call)));
    seen.push(JSON.stringify(logger.lines));

    for (const text of seen) expect(text).not.toContain(PASSWORD);
    const mountCalls = calls.filter((entry) => entry["method"] === "mount");
    expect(mountCalls).toHaveLength(1);
    const others = calls.filter((entry) => entry["method"] !== "mount");
    expect(JSON.stringify(others)).not.toContain(PASSWORD);
    expect(JSON.stringify(calls)).not.toContain(testHost.key.bytes.toString("base64"));
  });
});
