import type { RsyncRunResult } from "@notlost/contracts";
import { describe, expect, it } from "vitest";
import { HelperError, HelperUnavailable } from "../../../helper/index.ts";
import { interpretRsyncResult, interpretStartError } from "./exit-codes.ts";

const stats = { filesTransferred: 1, bytesTransferred: 10, filesDeleted: 0 };
const exited = (exitCode: number | null): RsyncRunResult => ({ exitCode, cancelled: false, stats, failure: null });

describe("interpretRsyncResult", () => {
  it.each([
    [0, { status: "succeeded", warning: null }],
    [24, { status: "succeeded", warning: { code: "files-vanished" } }],
    [23, { status: "failed", error: { code: "partial-transfer" } }],
    [1, { status: "failed", error: { code: "rsync-failed", message: "rsync stopped with exit code 1: a syntax or usage error." } }],
    [2, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("protocol incompatibility") } }],
    [3, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("selecting the input and output files") } }],
    [5, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("client-server protocol") } }],
    [10, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("socket I/O") } }],
    [11, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("file I/O") } }],
    [12, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("data stream") } }],
    [13, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("diagnostics") } }],
    [14, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("IPC") } }],
    [20, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("signal") } }],
    [21, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("waitpid") } }],
    [22, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("memory") } }],
    [25, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("max-delete") } }],
    [30, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("timeout in sending") } }],
    [35, { status: "failed", error: { code: "rsync-failed", message: expect.stringContaining("daemon") } }],
    [99, { status: "failed", error: { code: "rsync-failed", message: "rsync stopped with exit code 99." } }],
    [null, { status: "failed", error: { code: "rsync-failed", message: "rsync ended without an exit code." } }],
  ])("exit code %s", (exitCode, expected) => {
    expect(interpretRsyncResult(exited(exitCode), false)).toMatchObject(expected);
  });

  it("is cancelled only when the server asked for it, and interrupted otherwise", () => {
    const cancelled: RsyncRunResult = { exitCode: null, cancelled: true, stats: null, failure: null };
    expect(interpretRsyncResult(cancelled, true)).toEqual({ status: "cancelled" });
    expect(interpretRsyncResult(cancelled, false)).toMatchObject({ status: "failed", error: { code: "interrupted" } });
  });

  it("fails with rsync-failed and the helper's message when rsync could not run", () => {
    const result: RsyncRunResult = {
      exitCode: null,
      cancelled: false,
      stats: null,
      failure: { code: "CommandFailed", message: "rsync is missing" },
    };
    expect(interpretRsyncResult(result, false)).toEqual({ status: "failed", error: { code: "rsync-failed", message: "rsync is missing" } });
  });
});

describe("interpretStartError", () => {
  it("reads the helper's source-empty refusal", () => {
    const refusal = new HelperError("NotAllowed", "The source folder is empty.", { reason: "source-empty" });
    expect(interpretStartError(refusal)).toEqual({
      status: "failed",
      error: { code: "source-empty", message: "The source folder is empty." },
    });
  });

  it("tells an unreachable helper from another refusal", () => {
    expect(interpretStartError(new HelperUnavailable("gone"))).toMatchObject({ error: { code: "helper-unavailable" } });
    expect(interpretStartError(new HelperError("Busy", "A copy runs."))).toEqual({
      status: "failed",
      error: { code: "rsync-failed", message: "A copy runs." },
    });
  });
});
