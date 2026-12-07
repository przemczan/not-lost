import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { deployDirectory, repoRoot, run } from "./support.ts";

function shellScripts(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : shellScripts(path);
    return entry.name.endsWith(".sh") || path === join(deployDirectory, "bin/notlost") ? [path] : [];
  });
}

const scripts = [...shellScripts(deployDirectory), ...shellScripts(join(repoRoot, "scripts/release"))].map((path) =>
  relative(repoRoot, path),
);
const shellcheckInstalled = spawnSync("shellcheck", ["--version"]).status === 0;

describe("shell scripts", () => {
  it("finds the scripts", () => {
    expect(scripts).toEqual(expect.arrayContaining(["deploy/install.sh", "deploy/lib/host-tools.sh", "deploy/bin/notlost"]));
  });

  it.each(scripts)("%s has valid syntax", (script) => {
    const checked = run("bash", ["-n", join(repoRoot, script)]);
    expect(checked.stderr).toBe("");
    expect(checked.status).toBe(0);
  });

  it.skipIf(!shellcheckInstalled)("passes shellcheck --severity=style", () => {
    const checked = spawnSync("shellcheck", ["--severity=style", "--external-sources", ...scripts], { cwd: repoRoot, encoding: "utf8" });
    expect(checked.stdout).toBe("");
    expect(checked.status).toBe(0);
  });
});
