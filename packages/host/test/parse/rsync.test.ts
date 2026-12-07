import { describe, expect, it } from "vitest";
import { RsyncStatsCollector, parseRsyncLine } from "../../src/real/parse/rsync.ts";
import { readFixture } from "../support/fixture.ts";

const lines = (fixture: string) => readFixture(fixture).split("\n").filter(Boolean);

function collect(fixture: string, source: "stdout" | "stderr" = "stdout") {
  const collector = new RsyncStatsCollector();
  const events = lines(fixture).flatMap((line) => {
    const parsed = parseRsyncLine(source, line);
    collector.add(parsed);
    return parsed !== null && parsed.type !== "stat" ? [parsed] : [];
  });
  return { events, stats: collector.stats() };
}

describe("rsync progress2 lines", () => {
  it("reads bytes, percent and rate with 1024-based units", () => {
    expect(collect("rsync/progress2.txt").events).toEqual([
      { type: "progress", bytes: 32768, percent: 0, bytesPerSecond: 0 },
      { type: "progress", bytes: 104857600, percent: 9, bytesPerSecond: 104857600 },
      { type: "progress", bytes: 1234567890, percent: 100, bytesPerSecond: 58195968 },
    ]);
  });
});

describe("rsync itemized lines", () => {
  it("logs copied files and deletions, and skips directories and attribute-only changes", () => {
    expect(collect("rsync/itemized.txt")).toEqual({
      events: [
        { type: "log", kind: "copied", text: "photos/IMG 0001.jpg" },
        { type: "log", kind: "copied", text: "notes.txt" },
        { type: "log", kind: "copied", text: "link -> notes.txt" },
        { type: "log", kind: "deleted", text: "old/gone.txt" },
        { type: "log", kind: "deleted", text: "old/" },
      ],
      stats: { filesTransferred: 0, bytesTransferred: 0, filesDeleted: 2 },
    });
  });
});

describe("rsync stats", () => {
  it("reads exact bytes and deletions", () => {
    const { events, stats } = collect("rsync/stats-with-deletions.txt");
    expect(events).toEqual([]);
    expect(stats).toEqual({ filesTransferred: 5, bytesTransferred: 1234567, filesDeleted: 2 });
  });

  it("reads rsync 3.0 output, which has no deleted-files line", () => {
    expect(collect("rsync/stats-no-deleted-line.txt").stats).toEqual({ filesTransferred: 2, bytesTransferred: 60, filesDeleted: 0 });
  });
});

describe("rsync stderr", () => {
  it("is logged as errors", () => {
    expect(collect("rsync/stderr-errors.txt", "stderr").events).toEqual([
      { type: "log", kind: "error", text: expect.stringContaining("Permission denied (13)") },
      { type: "log", kind: "error", text: expect.stringContaining("(code 23)") },
    ]);
  });
});
