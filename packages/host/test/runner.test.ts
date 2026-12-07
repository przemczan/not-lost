import { describe, expect, it } from "vitest";
import { CommandCancelled, CommandFailed, CommandNotFound, CommandTimedOut } from "../src/errors.ts";
import { FIXED_PATH, createCommandRunner, runChecked, type StreamLine } from "../src/real/runner.ts";

const runner = createCommandRunner({ killGraceMs: 200 });
const node = (script: string, ...args: string[]) => [process.execPath, "-e", script, ...args];

describe("command runner: run", () => {
  it("returns the exit code, stdout and stderr", async () => {
    const result = await runner.run(node("console.log('out'); console.error('err'); process.exit(3)"));
    expect(result).toEqual({ exitCode: 3, stdout: "out\n", stderr: "err\n" });
  });

  it("passes $(…), quotes and globs literally, since no shell reads them", async () => {
    const tricky = ["$(echo pwned)", "`echo pwned`", "a; echo pwned", "*", "'quoted' \"double\""];
    const result = await runner.run(node("console.log(JSON.stringify(process.argv.slice(1)))", ...tricky));
    expect(JSON.parse(result.stdout)).toEqual(tricky);
  });

  it("starts the command with only PATH and what the caller passes", async () => {
    process.env["NOTLOST_TEST_SECRET"] = "from-the-parent";
    try {
      const result = await runner.run(node("console.log(JSON.stringify(process.env))"), { env: { USER: "alice", PATH: "/evil" } });
      expect(JSON.parse(result.stdout)).toEqual({ USER: "alice", PATH: FIXED_PATH });
    } finally {
      delete process.env["NOTLOST_TEST_SECRET"];
    }
  });

  it("rejects CommandNotFound for a missing binary", async () => {
    await expect(runner.run(["notlost-no-such-binary"])).rejects.toBeInstanceOf(CommandNotFound);
  });

  it("rejects CommandTimedOut, and kills a command that ignores SIGTERM", async () => {
    const stubborn = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
    const started = Date.now();
    await expect(runner.run(node(stubborn), { timeoutMs: 100 })).rejects.toBeInstanceOf(CommandTimedOut);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it("rejects CommandCancelled when the signal aborts", async () => {
    const controller = new AbortController();
    const running = runner.run(node("setInterval(() => {}, 1000)"), { signal: controller.signal });
    setTimeout(() => controller.abort(), 50);
    await expect(running).rejects.toBeInstanceOf(CommandCancelled);
  });

  it("does not start a command whose signal is already aborted", async () => {
    await expect(runner.run(node("console.log(1)"), { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(CommandCancelled);
  });

  it("refuses an empty argv", async () => {
    await expect(async () => runner.run([])).rejects.toThrow(TypeError);
  });
});

describe("runChecked", () => {
  it("throws CommandFailed with the exit code and stderr", async () => {
    const failure = await runChecked(runner, node("console.error('bad'); process.exit(2)")).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CommandFailed);
    expect(failure).toMatchObject({ exitCode: 2, stderr: "bad\n" });
  });
});

describe("command runner: stream", () => {
  it("splits lines on \\n and \\r, and tags the stream", async () => {
    const lines: StreamLine[] = [];
    const handle = runner.stream(node("process.stdout.write('one\\ntwo\\rthree\\r\\nfour'); console.error('oops')"), {
      onLine: (line) => lines.push(line),
    });
    expect(await handle.done).toEqual({ exitCode: 0 });
    expect(lines.filter((line) => line.source === "stdout").map((line) => line.text)).toEqual(["one", "two", "three", "four"]);
    expect(lines.filter((line) => line.source === "stderr").map((line) => line.text)).toEqual(["oops"]);
  });

  it("cancel() stops the command and done rejects CommandCancelled", async () => {
    const handle = runner.stream(node("setInterval(() => {}, 1000)"), { onLine: () => undefined });
    handle.cancel();
    await expect(handle.done).rejects.toBeInstanceOf(CommandCancelled);
  });
});
