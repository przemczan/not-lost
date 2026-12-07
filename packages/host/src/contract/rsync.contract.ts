import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RsyncEvent, RsyncPort, RsyncRequest, RsyncResult } from "../ports/rsync.ts";

export interface RsyncHarness {
  readonly port: RsyncPort;
  readonly sourceDirectory: string;
  readonly destinationDirectory: string;
  /** Replaces the tree: relative path to file content. */
  writeSource(files: Record<string, string>): Promise<void>;
  writeDestination(files: Record<string, string>): Promise<void>;
  /** Relative path to size in bytes. */
  readDestination(): Promise<Record<string, number>>;
  cleanup(): Promise<void>;
}

const bytes = (files: Record<string, string>): Record<string, number> =>
  Object.fromEntries(Object.entries(files).map(([path, content]) => [path, Buffer.byteLength(content)]));

export function describeRsyncContract(name: string, makeHarness: () => Promise<RsyncHarness>): void {
  describe(`RsyncPort contract: ${name}`, () => {
    let harness: RsyncHarness;
    beforeEach(async () => {
      harness = await makeHarness();
    });
    afterEach(async () => {
      await harness.cleanup();
    });

    async function sync(overrides: Partial<RsyncRequest> = {}): Promise<{ result: RsyncResult; events: RsyncEvent[] }> {
      const run = harness.port.start({
        source: harness.sourceDirectory,
        destination: harness.destinationDirectory,
        mirror: false,
        excludes: [],
        dryRun: false,
        ...overrides,
      });
      const events: RsyncEvent[] = [];
      for await (const event of run.events) events.push(event);
      return { result: await run.result, events };
    }

    it("copies new files and reports exact stats", async () => {
      const files = { "a.txt": "hello", "sub/b.txt": "world!!" };
      await harness.writeSource(files);
      const { result, events } = await sync();
      expect(result).toEqual({ exitCode: 0, cancelled: false, stats: { filesTransferred: 2, bytesTransferred: 12, filesDeleted: 0 } });
      expect(await harness.readDestination()).toEqual(bytes(files));
      expect(logs(events, "copied").toSorted()).toEqual(["a.txt", "sub/b.txt"]);
    });

    it("keeps files that are gone from the source unless mirroring", async () => {
      await harness.writeSource({ "a.txt": "hello" });
      await harness.writeDestination({ "old.txt": "old" });
      await sync();
      expect(await harness.readDestination()).toEqual({ "a.txt": 5, "old.txt": 3 });
    });

    it("deletes files that are gone from the source when mirroring", async () => {
      await harness.writeSource({ "a.txt": "hello" });
      await harness.writeDestination({ "old.txt": "old" });
      const { result, events } = await sync({ mirror: true });
      expect(result.stats).toEqual({ filesTransferred: 1, bytesTransferred: 5, filesDeleted: 1 });
      expect(logs(events, "deleted")).toEqual(["old.txt"]);
      expect(await harness.readDestination()).toEqual({ "a.txt": 5 });
    });

    it("leaves excluded files out", async () => {
      await harness.writeSource({ "keep.txt": "keep", "skip.tmp": "skip" });
      await sync({ excludes: ["*.tmp"] });
      expect(await harness.readDestination()).toEqual({ "keep.txt": 4 });
    });

    it("changes nothing on a dry run, but says what it would delete", async () => {
      await harness.writeSource({ "a.txt": "hello" });
      await harness.writeDestination({ "old.txt": "old" });
      const { result, events } = await sync({ mirror: true, dryRun: true });
      expect(result.exitCode).toBe(0);
      expect(logs(events, "deleted")).toEqual(["old.txt"]);
      expect(await harness.readDestination()).toEqual({ "old.txt": 3 });
    });

    it("reports a cancelled run", async () => {
      await harness.writeSource({ "a.txt": "hello" });
      const run = harness.port.start({
        source: harness.sourceDirectory,
        destination: harness.destinationDirectory,
        mirror: false,
        excludes: [],
        dryRun: false,
      });
      run.cancel();
      const result = await run.result;
      expect(result.cancelled).toBe(true);
      expect(result.exitCode).toBeNull();
    });

    it("gives the exit code and an error line when the source is missing", async () => {
      const { result, events } = await sync({ source: `${harness.sourceDirectory}-missing` });
      expect(result.exitCode).not.toBe(0);
      expect(result.cancelled).toBe(false);
      expect(logs(events, "error")).not.toEqual([]);
    });
  });
}

function logs(events: RsyncEvent[], kind: string): string[] {
  return events.flatMap((event) => (event.type === "log" && event.kind === kind ? [event.text] : []));
}
