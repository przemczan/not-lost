import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fixturesDirectory, readFixtureHeader } from "../support/fixture.ts";

function textFixtures(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) return entry === "sysfs" ? [] : textFixtures(full);
    return [path.relative(fixturesDirectory, full)];
  });
}

describe("fixtures", () => {
  it.each(textFixtures(fixturesDirectory))("%s names its source", (name) => {
    expect(readFixtureHeader(name)[0]).toMatch(/^# source: .+/);
  });
});
