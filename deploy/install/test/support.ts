import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
export const installScript = join(repoRoot, "deploy/install.sh");

export interface Run {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly input?: string;
}

export function run(command: string, args: readonly string[], options: RunOptions = {}): Run {
  const result = spawnSync(command, [...args], {
    encoding: "utf8",
    env: { PATH: process.env["PATH"], ...options.env },
    input: options.input ?? "",
  });
  if (result.error !== undefined) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Runs a bash snippet with `script` sourced first (its `main` doesn't run when sourced). */
export function sourced(script: string, snippet: string, options: RunOptions = {}): Run {
  // $0 is not the script, so its `main` guard (BASH_SOURCE[0] == $0) keeps it from running.
  return run("bash", ["-c", `set -euo pipefail; source "$1"; ${snippet}`, "test", script], options);
}

export function readRepoFile(path: string): string {
  return readFileSync(join(repoRoot, path), "utf8");
}

export function temporaryDirectory(): string {
  return mkdtempSync(join(tmpdir(), "notlost-install-test-"));
}

export const deployDirectory = join(repoRoot, "deploy");

/** A release tarball's folder, laid out as assemble-bundle.sh does, with stand-ins for the built server and helper. */
export function makeBundle(version: string, arch = "x64"): string {
  const bundle = join(temporaryDirectory(), `notlost-${version}-linux-${arch}`);
  mkdirSync(join(bundle, "server/dist"), { recursive: true });
  mkdirSync(join(bundle, "helper/dist"), { recursive: true });
  mkdirSync(join(bundle, "release-signing-keys"));
  writeFileSync(join(bundle, "server/dist/main.js"), "// stand-in\n");
  writeFileSync(join(bundle, "server/dist/cli.js"), "// stand-in\n");
  writeFileSync(join(bundle, "helper/dist/main.js"), "// stand-in\n");
  writeFileSync(join(bundle, "VERSION"), `${version}\n`);
  writeFileSync(join(bundle, "ARCH"), `${arch}\n`);
  writeFileSync(join(bundle, "bootstrap-install.sh"), "#!/bin/bash\n");
  copyFileSync(installScript, join(bundle, "install.sh"));
  for (const folder of ["lib", "systemd", "sysusers", "bin", "keys"]) {
    cpSync(join(deployDirectory, folder), join(bundle, "deploy", folder), { recursive: true });
  }
  return bundle;
}

/** Runs the bundle's install.sh into a DESTDIR; `env` adds to the environment (such as stubs on PATH). */
export function install(
  bundle: string,
  destdir: string,
  args: readonly string[] = ["--yes", "--listen", "192.168.1.10"],
  env: NodeJS.ProcessEnv = {},
): Run {
  return run("bash", [join(bundle, "install.sh"), ...args], { env: { DESTDIR: destdir, ...env } });
}

/** A folder of executable stand-ins, each printing the given script body; returns the folder, for PATH. */
export function stubCommands(stubs: Readonly<Record<string, string>>): string {
  const folder = temporaryDirectory();
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(folder, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
  }
  return folder;
}

export interface LayoutRow {
  readonly path: string;
  readonly owner: string;
  /** Octal such as "755"; "-" for the symlink. */
  readonly mode: string;
  readonly kind: "d" | "f" | "l";
  readonly optional: boolean;
}

function layoutKind(kind: string): LayoutRow["kind"] {
  if (kind === "d" || kind === "f" || kind === "l") return kind;
  throw new Error(`Unknown layout kind "${kind}".`);
}

/** install.sh's layout_rows for a version. */
export function scriptLayout(version: string): LayoutRow[] {
  const printed = sourced(installScript, `VERSION=${version}; layout_rows`);
  if (printed.status !== 0) throw new Error(printed.stderr);
  return printed.stdout
    .trim()
    .split("\n")
    .map((line) => {
      const [path = "", owner = "", mode = "", kind = ""] = line.split(" ");
      return { path, owner, mode, kind: layoutKind(kind.replace("?", "")), optional: kind.endsWith("?") };
    });
}
