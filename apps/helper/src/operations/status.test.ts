import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HELPER_PROTOCOL_VERSION } from "@notlost/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { createTestHost } from "../testing/context.ts";
import { statusHandlers } from "./status.ts";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function host(withoutKey = false) {
  const tmpDir = mkdtempSync(join(tmpdir(), "helper-status-"));
  directories.push(tmpDir);
  return createTestHost({ tmpDir, withoutKey });
}

const call = { signal: new AbortController().signal };

describe("helper.status", () => {
  it("reports version, protocol, key and runs", async () => {
    const { context } = host();
    const status = await statusHandlers(context)["helper.status"]({}, call);
    expect(status).toEqual({ version: "0.0.0-test", protocol: HELPER_PROTOCOL_VERSION, keyPresent: true, runs: 0 });
  });

  it("says the key is missing without failing", async () => {
    const { context } = host(true);
    const status = await statusHandlers(context)["helper.status"]({}, call);
    expect(status.keyPresent).toBe(false);
  });
});
