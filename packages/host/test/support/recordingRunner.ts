import type { CommandOptions, CommandResult, CommandRunner, StreamHandle, StreamOptions } from "../../src/real/runner.ts";

export interface RecordedCall {
  readonly argv: readonly string[];
  readonly options: CommandOptions;
}

type Reply = Partial<CommandResult> | ((argv: readonly string[]) => Partial<CommandResult>);

/** A runner that runs nothing: it records each call and answers from a script. */
export class RecordingRunner implements CommandRunner {
  readonly calls: RecordedCall[] = [];
  private readonly replies: Reply[] = [];

  reply(reply: Reply): this {
    this.replies.push(reply);
    return this;
  }

  run(argv: readonly string[], options: CommandOptions = {}): Promise<CommandResult> {
    this.calls.push({ argv, options });
    const reply = this.replies.shift() ?? {};
    const result = typeof reply === "function" ? reply(argv) : reply;
    return Promise.resolve({ exitCode: 0, stdout: "", stderr: "", ...result });
  }

  stream(argv: readonly string[], options: StreamOptions): StreamHandle {
    this.calls.push({ argv, options });
    return { cancel: () => undefined, done: Promise.resolve({ exitCode: 0 }) };
  }

  get argvs(): (readonly string[])[] {
    return this.calls.map((call) => call.argv);
  }
}
