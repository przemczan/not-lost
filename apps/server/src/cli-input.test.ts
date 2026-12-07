import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { readFirstLine } from "./cli-input.ts";

describe("readFirstLine", () => {
  it("reads only the first line of piped input, without its line ending", async () => {
    expect(await readFirstLine(Readable.from([Buffer.from("correct horse\r\nsecond line\n")]))).toBe("correct horse");
  });

  it("keeps a character whole when it is split across chunks", async () => {
    const bytes = Buffer.from("pässwörd-long\n");
    const input = Readable.from([bytes.subarray(0, 2), bytes.subarray(2)], { objectMode: false });

    expect(await readFirstLine(input)).toBe("pässwörd-long");
  });

  it("reads input without a final newline", async () => {
    expect(await readFirstLine(Readable.from([Buffer.from("no newline")]))).toBe("no newline");
  });
});
