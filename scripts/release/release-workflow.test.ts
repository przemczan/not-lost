import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(path.join(import.meta.dirname, "../../.github/workflows/release.yml"), "utf8");

/** Each job's text under `jobs:`, by its name (the lines indented by two spaces start one). */
function jobs(): Map<string, string> {
  const body = workflow.slice(workflow.indexOf("\njobs:\n") + "\njobs:\n".length);
  const found = new Map<string, string>();
  let name: string | undefined;
  for (const line of body.split("\n")) {
    const header = /^ {2}([a-z][a-z0-9-]*):$/.exec(line);
    if (header !== null) {
      name = header[1];
      if (name !== undefined) found.set(name, "");
    } else if (name !== undefined && !line.trimStart().startsWith("#")) {
      found.set(name, `${found.get(name) ?? ""}${line}\n`);
    }
  }
  return found;
}

describe("the Release workflow", () => {
  const all = jobs();
  const sign = all.get("sign") ?? "";
  const publish = all.get("publish") ?? "";

  it("runs the four jobs, building each architecture natively", () => {
    expect([...all.keys()]).toEqual(["version", "build", "sign", "publish"]);
    expect(all.get("build")).toContain("runner: ubuntu-24.04\n");
    expect(all.get("build")).toContain("runner: ubuntu-24.04-arm\n");
  });

  const gate = /^ {4}if: (.*)$/mu.exec(all.get("version") ?? "")?.[1] ?? "";

  it("releases on a push, or a manual run that is not a dry run, only once RELEASES_ENABLED is true", () => {
    expect(workflow).toMatch(/^on:\n {2}push:\n {4}branches:\n {6}- main\n/mu);
    expect(gate).toBe("(github.event_name == 'workflow_dispatch' && inputs.dry_run) || vars.RELEASES_ENABLED == 'true'");
  });

  it("never gates a manual dry run on the variable", () => {
    expect(workflow).toMatch(/^ {2}workflow_dispatch:\n {4}inputs:\n {6}dry_run:/mu);
    // The gate sits on the version job alone; the jobs after it follow it.
    for (const [name, text] of all) {
      if (name === "version") continue;
      expect(text, name).not.toContain("RELEASES_ENABLED");
    }
    // A dry run dispatch makes the first half of the condition true, so the variable isn't read.
    expect(gate).toMatch(/^\(github\.event_name == 'workflow_dispatch' && inputs\.dry_run\) \|\| /u);
  });

  it("keeps no cache in any job", () => {
    expect(workflow).not.toMatch(/actions\/cache/u);
    expect(workflow).not.toMatch(/^\s+cache:/mu);
    expect(workflow).not.toMatch(/restore-keys/u);
    // setup-node's automatic pnpm cache is off wherever it is used.
    expect(workflow.match(/actions\/setup-node@/gu)?.length).toBe(workflow.match(/package-manager-cache: false/gu)?.length);
  });

  it("references every Action by commit SHA", () => {
    const uses = [...workflow.matchAll(/uses: (\S+)/gu)].map((match) => match[1] ?? "");
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/u);
  });

  it("checks out only what signing needs in the sign job", () => {
    expect(sign).toContain("sparse-checkout: |");
    expect(sign).toContain("sparse-checkout-cone-mode: false");
    expect(sign).toContain("/deploy/keys/release-signing/");
    expect(sign).toContain("/scripts/release/sign-checksums.ts");
    expect(sign).not.toMatch(/sparse-checkout: \|[\s\S]*\n {12}\/(apps|packages)/u);
  });

  it("signs between the builds and the publishing, and never on a dry run", () => {
    expect(sign).toContain("needs: [version, build]");
    expect(sign).toContain("if: needs.version.outputs.tag != ''");
    expect(publish).toMatch(/needs: \[[^\]]*\bsign\b[^\]]*\]/);
  });

  it("gives only the sign job the release-signing environment and its secrets", () => {
    for (const [name, text] of all) {
      if (name === "sign") continue;
      expect(text, name).not.toMatch(/environment:/);
      expect(text, name).not.toMatch(/secrets\./);
    }
    expect(sign).toContain("environment: release-signing");
    expect(sign).toContain("RELEASE_SIGNING_KEY: ${{ secrets.RELEASE_SIGNING_KEY }}");
    expect(sign).toContain("permissions:\n      contents: read\n");
    expect(sign).not.toContain("contents: write");
  });

  it("takes the previous signing key from an optional secret", () => {
    expect(sign).toContain("RELEASE_SIGNING_KEY_PREVIOUS: ${{ secrets.RELEASE_SIGNING_KEY_PREVIOUS }}");
  });

  it("signs SHA256SUMS over the tarballs and the one-line installer, and publishes both files", () => {
    expect(sign).toContain("sha256sum -- *.tar.gz install.sh > SHA256SUMS");
    expect(sign).toContain("node scripts/release/sign-checksums.ts out");
    expect(publish).toContain("sha256sum --check --strict SHA256SUMS");
    expect(publish).toContain("out/SHA256SUMS out/SHA256SUMS.sig");
  });
});
