import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const fixturesDirectory = path.join(import.meta.dirname, "..", "fixtures");

/** A fixture's text without its leading `#` header lines (they name the source). */
export function readFixture(name: string): string {
  const lines = readFileSync(path.join(fixturesDirectory, name), "utf8").split("\n");
  while (lines[0]?.startsWith("# ")) lines.shift();
  return lines.join("\n");
}

export function readFixtureHeader(name: string): string[] {
  return readFileSync(path.join(fixturesDirectory, name), "utf8")
    .split("\n")
    .filter((line) => line.startsWith("# "));
}

/** A fixture without its header, as a file, for adapters that read a path. */
export function fixtureAsTempFile(name: string): string {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "notlost-fixture-")), path.basename(name));
  writeFileSync(file, readFixture(name));
  return file;
}
