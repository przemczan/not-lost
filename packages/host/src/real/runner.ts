import { spawn } from "node:child_process";
import { constants } from "node:os";
import { CommandCancelled, CommandFailed, CommandNotFound, CommandTimedOut } from "../errors.ts";
import { KILL_GRACE_MS } from "./timeouts.ts";

/** The only PATH a host command gets, whatever the caller's environment. */
export const FIXED_PATH = "/usr/sbin:/usr/bin:/sbin:/bin";

export interface CommandOptions {
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** The whole environment of the command except `PATH`, which is fixed. Never logged. */
  readonly env?: Readonly<Record<string, string>>;
}

export interface CommandResult {
  /** 128 plus the signal number when a signal ended the command. */
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface StreamLine {
  readonly source: "stdout" | "stderr";
  readonly text: string;
}

export interface StreamOptions extends CommandOptions {
  readonly onLine: (line: StreamLine) => void;
}

export interface StreamHandle {
  cancel(): void;
  /** Resolves when the command ends, whatever its exit code. Rejects with the typed errors of `run`. */
  readonly done: Promise<{ readonly exitCode: number }>;
}

export interface CommandRunner {
  /** Resolves on any exit code; rejects `CommandNotFound`, `CommandTimedOut` or `CommandCancelled`. */
  run(argv: readonly string[], options?: CommandOptions): Promise<CommandResult>;
  /** Like `run`, with output delivered as lines, split on `\n` and `\r` (rsync progress uses `\r`). */
  stream(argv: readonly string[], options: StreamOptions): StreamHandle;
}

/** Runs `argv` and throws `CommandFailed` unless it exits 0. */
export async function runChecked(runner: CommandRunner, argv: readonly string[], options?: CommandOptions): Promise<CommandResult> {
  const result = await runner.run(argv, options);
  if (result.exitCode !== 0) throw new CommandFailed(argv, result.exitCode, result.stderr);
  return result;
}

export interface RunnerOptions {
  readonly killGraceMs?: number;
}

export function createCommandRunner({ killGraceMs = KILL_GRACE_MS }: RunnerOptions = {}): CommandRunner {
  function execute(
    argv: readonly string[],
    options: CommandOptions,
    onOutput: (source: "stdout" | "stderr", chunk: string) => void,
  ): { cancel: () => void; done: Promise<number> } {
    const controller = new AbortController();
    const [command, ...args] = argv;
    if (command === undefined) throw new TypeError("argv must not be empty");

    const done = new Promise<number>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new CommandCancelled(argv));
        return;
      }
      const child = spawn(command, args, {
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...options.env, PATH: FIXED_PATH },
      });

      let outcome: "timed-out" | "cancelled" | null = null;
      let killTimer: NodeJS.Timeout | undefined;
      const terminate = (reason: "timed-out" | "cancelled") => {
        if (outcome !== null) return;
        outcome = reason;
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), killGraceMs);
      };
      const timeoutTimer = options.timeoutMs === undefined ? undefined : setTimeout(() => terminate("timed-out"), options.timeoutMs);
      const cancel = () => terminate("cancelled");
      options.signal?.addEventListener("abort", cancel, { once: true });
      controller.signal.addEventListener("abort", cancel, { once: true });
      const cleanup = () => {
        clearTimeout(timeoutTimer);
        clearTimeout(killTimer);
        options.signal?.removeEventListener("abort", cancel);
      };

      child.stdout.setEncoding("utf8").on("data", (chunk: string) => onOutput("stdout", chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => onOutput("stderr", chunk));
      child.once("error", (error: NodeJS.ErrnoException) => {
        cleanup();
        reject(error.code === "ENOENT" ? new CommandNotFound(command, { cause: error }) : error);
      });
      child.once("close", (code, signal) => {
        cleanup();
        if (outcome === "timed-out") reject(new CommandTimedOut(argv, options.timeoutMs ?? 0));
        else if (outcome === "cancelled") reject(new CommandCancelled(argv));
        else resolve(code ?? 128 + (signal ? (constants.signals[signal] ?? 0) : 0));
      });
    });
    return { cancel: () => controller.abort(), done };
  }

  return {
    async run(argv, options = {}) {
      let stdout = "";
      let stderr = "";
      const { done } = execute(argv, options, (source, chunk) => {
        if (source === "stdout") stdout += chunk;
        else stderr += chunk;
      });
      const exitCode = await done;
      return { exitCode, stdout, stderr };
    },

    stream(argv, { onLine, ...options }) {
      const pending = { stdout: "", stderr: "" };
      const emit = (source: "stdout" | "stderr", text: string) => {
        if (text !== "") onLine({ source, text });
      };
      const { cancel, done } = execute(argv, options, (source, chunk) => {
        const parts = (pending[source] + chunk).split(/[\r\n]/);
        pending[source] = parts.pop() ?? "";
        for (const part of parts) emit(source, part);
      });
      return {
        cancel,
        done: done.then((exitCode) => {
          emit("stdout", pending.stdout);
          emit("stderr", pending.stderr);
          return { exitCode };
        }),
      };
    },
  };
}
