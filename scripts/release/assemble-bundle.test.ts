import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const assemble = path.join(import.meta.dirname, "assemble-bundle.sh");
const buildTarball = path.join(import.meta.dirname, "build-tarball.sh");
const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporaryFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), "assemble-bundle-"));
  folders.push(folder);
  return folder;
}

function write(file: string, content: string, mode = 0o644): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content, { mode });
}

const KEY_ID = "0123456789abcdef";

/** A stand-in for the repository: what assemble-bundle.sh copies, with a pinned key unless told not to. */
function standInRepository(options: { pinKey?: boolean } = {}): string {
  const root = temporaryFolder();
  write(path.join(root, "deploy/install.sh"), "#!/bin/bash\necho install\n", 0o755);
  write(path.join(root, "deploy/bin/notlost"), "#!/bin/bash\necho cli\n", 0o755);
  write(path.join(root, "deploy/lib/common.sh"), "# library\n");
  write(path.join(root, "deploy/systemd/notlost.service"), "[Service]\n");
  write(path.join(root, "deploy/sysusers/notlost.conf"), "u notlost\n");
  write(path.join(root, "deploy/keys/nodesource-deb.asc"), "armored key\n");
  write(path.join(root, "deploy/keys/release-signing/.gitkeep"), "");
  if (options.pinKey ?? true) write(path.join(root, `deploy/keys/release-signing/${KEY_ID}.pem`), "public key\n");
  write(path.join(root, "docs/platform/install.md"), "# Install\n");
  write(path.join(root, "scripts/release/bootstrap-install.sh"), "#!/bin/bash\necho bootstrap\n", 0o755);
  return root;
}

/** Stand-ins for `pnpm deploy --prod`'s output of the server and of the helper. */
function standInDeploys(): { server: string; helper: string } {
  const root = temporaryFolder();
  const server = path.join(root, "server");
  const helper = path.join(root, "helper");
  write(path.join(server, "package.json"), '{"name":"@notlost/server"}\n');
  write(path.join(server, "dist/main.js"), "// server\n");
  write(path.join(server, "dist/cli.js"), "// cli\n");
  write(path.join(server, "node_modules/fastify/index.js"), "// dependency\n");
  write(path.join(helper, "package.json"), '{"name":"@notlost/helper"}\n');
  write(path.join(helper, "dist/main.js"), "// helper\n");
  return { server, helper };
}

function listing(folder: string, prefix = ""): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .flatMap((entry) =>
      entry.isDirectory() ? listing(path.join(folder, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
    )
    .toSorted();
}

function assembleBundle(root: string, args: string[]) {
  return spawnSync(assemble, args, { encoding: "utf8", env: { PATH: process.env["PATH"], NOTLOST_SOURCE_ROOT: root } });
}

describe("assemble-bundle.sh", () => {
  it("lays out the tarball's folder", () => {
    const root = standInRepository();
    const { server, helper } = standInDeploys();
    const sbom = path.join(temporaryFolder(), "sbom.cdx.json");
    write(sbom, '{"bomFormat":"CycloneDX"}\n');
    const out = path.join(temporaryFolder(), "bundle");

    const result = assembleBundle(root, [server, helper, "1.2.3", "arm64", out, sbom]);

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(listing(out)).toEqual([
      "ARCH",
      "VERSION",
      "bootstrap-install.sh",
      "deploy/bin/notlost",
      "deploy/keys/nodesource-deb.asc",
      "deploy/lib/common.sh",
      "deploy/systemd/notlost.service",
      "deploy/sysusers/notlost.conf",
      "docs/install.md",
      "helper/dist/main.js",
      "helper/package.json",
      "install.sh",
      `release-signing-keys/${KEY_ID}.pem`,
      "sbom.cdx.json",
      "server/dist/cli.js",
      "server/dist/main.js",
      "server/node_modules/fastify/index.js",
      "server/package.json",
    ]);
    expect(readFileSync(path.join(out, "VERSION"), "utf8")).toBe("1.2.3\n");
    expect(readFileSync(path.join(out, "ARCH"), "utf8")).toBe("arm64\n");
    expect(readFileSync(path.join(out, "docs/install.md"), "utf8")).toBe("# Install\n");
    // The tarball's own installer is deploy/install.sh; the one-line installer rides along for it to keep.
    expect(readFileSync(path.join(out, "install.sh"), "utf8")).toContain("echo install");
    expect(readFileSync(path.join(out, "bootstrap-install.sh"), "utf8")).toContain("echo bootstrap");
    for (const executable of ["install.sh", "bootstrap-install.sh", "deploy/bin/notlost"]) {
      expect(statSync(path.join(out, executable)).mode & 0o111, executable).not.toBe(0);
    }
    expect(statSync(path.join(out, `release-signing-keys/${KEY_ID}.pem`)).mode & 0o777).toBe(0o644);
  });

  it("leaves the SBOM out when none is given", () => {
    const { server, helper } = standInDeploys();
    const out = path.join(temporaryFolder(), "bundle");
    expect(assembleBundle(standInRepository(), [server, helper, "1.2.3", "x64", out]).status).toBe(0);
    expect(listing(out)).not.toContain("sbom.cdx.json");
  });

  it("refuses when no signing key is pinned, and writes nothing", () => {
    const { server, helper } = standInDeploys();
    const out = path.join(temporaryFolder(), "bundle");
    const result = assembleBundle(standInRepository({ pinKey: false }), [server, helper, "1.2.3", "x64", out]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("holds no key");
    expect(() => statSync(out)).toThrow(/ENOENT/);
  });

  it.each([
    ["the server's dist/main.js", "server", "dist/main.js"],
    ["the server's dist/cli.js", "server", "dist/cli.js"],
    ["the helper's dist/main.js", "helper", "dist/main.js"],
  ] as const)("refuses when %s is missing", (_, which, file) => {
    const deploys = standInDeploys();
    rmSync(path.join(deploys[which], file));
    const out = path.join(temporaryFolder(), "bundle");
    const result = assembleBundle(standInRepository(), [deploys.server, deploys.helper, "1.2.3", "x64", out]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${file} is missing`);
  });

  it("refuses an architecture that isn't x64 or arm64, and an output folder that exists", () => {
    const { server, helper } = standInDeploys();
    const root = standInRepository();
    expect(assembleBundle(root, [server, helper, "1.2.3", "riscv64", path.join(temporaryFolder(), "bundle")]).stderr).toContain(
      "x64 or arm64",
    );
    expect(assembleBundle(root, [server, helper, "1.2.3", "x64", temporaryFolder()]).stderr).toContain("exists already");
  });

  it("prints its usage for the wrong number of arguments", () => {
    const result = assembleBundle(standInRepository(), ["only-one"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("assemble-bundle.sh <server dir>");
  });
});

describe("build-tarball.sh", () => {
  const script = readFileSync(buildTarball, "utf8");

  it("pins cdxgen to an exact version", () => {
    expect(script).toMatch(/^readonly CDXGEN=@cyclonedx\/cdxgen@\d+\.\d+\.\d+$/mu);
  });

  it("writes a sorted, root-owned pax archive", () => {
    for (const option of ["--format=pax", "--owner=0", "--group=0", "--numeric-owner", "--sort=name"]) {
      expect(script).toContain(option);
    }
  });

  it("names the tarball notlost-<version>-linux-<arch>.tar.gz and builds the server", () => {
    expect(script).toContain('name="notlost-$version-linux-$arch"');
    expect(script).toContain("pnpm --filter '@notlost/server...' build");
    expect(script).toContain("pnpm --filter @notlost/server deploy --prod");
    expect(script).toContain("pnpm --filter @notlost/helper deploy --prod");
  });

  it("refuses to build before any signing key is pinned", () => {
    expect(script).toContain("deploy/keys/release-signing/*.pem");
    expect(script).toContain("holds no key");
  });
});
