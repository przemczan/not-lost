import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { readRepoFile, repoRoot, run, sourced, temporaryDirectory, type Run } from "./support.ts";

const bootstrapScript = join(repoRoot, "scripts/release/bootstrap-install.sh");
const arch = process.arch === "arm64" ? "arm64" : "x64";
const otherArch = arch === "x64" ? "arm64" : "x64";
const releasesUrl = "https://github.com/przemczan/not-lost/releases";

/** The pinned public keys' file names (the folder's .gitkeep is none). */
const pinnedKeyFiles = (): string[] =>
  readdirSync(join(repoRoot, "deploy/keys/release-signing"))
    .filter((name) => name.endsWith(".pem"))
    .toSorted();

const installed = (command: string): boolean => run("bash", ["-c", `command -v ${command}`]).status === 0;

// A stand-in for the tarball's install.sh: prints what it was given and where its stdin comes from.
const fakeInstaller = `#!/bin/bash
printf 'installer: %s\\n' "$@"
if [[ -t 0 ]]; then echo "stdin: terminal"; else echo "stdin: $(readlink /proc/self/fd/0)"; fi
`;

// A stand-in for curl that serves the releases folder in $FAKE_RELEASES as GitHub serves them, failing
// as curl does: 22 for a 404, 63 for a file over --max-filesize, which $FAKE_CURL_EXCEED can force for
// a file name. Each request is logged to $FAKE_CURL_LOG as `<file name> <cap>`.
const fakeCurl = `#!/bin/bash
url="" out="" cap=""
while (($# > 0)); do
  case "$1" in
    --output) out="$2"; shift ;;
    --max-filesize) cap="$2"; shift ;;
    --retry | --proto) shift ;;
    -*) ;;
    *) url="$1" ;;
  esac
  shift
done
echo "\${url##*/} $cap" >>"$FAKE_CURL_LOG"
[[ "$url" == "${releasesUrl}/"* ]] || exit 6
file="$FAKE_RELEASES/\${url#"${releasesUrl}/"}"
[[ -f "$file" ]] || exit 22
[[ "\${url##*/}" != "\${FAKE_CURL_EXCEED:-}" ]] || exit 63
cp -- "$file" "$out"
`;

interface SigningKey {
  readonly id: string;
  readonly privateKey: KeyObject;
  readonly publicKeyPem: string;
}

/** An Ed25519 key pair and its key id: the first 16 hex digits of the SHA-256 of its raw 32 bytes. */
function signingKey(): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const raw = Buffer.from(publicKey.export({ format: "jwk" }).x ?? "", "base64url");
  const id = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  return { id, privateKey, publicKeyPem: publicKey.export({ format: "pem", type: "spki" }).toString() };
}

/** The keys the tests' installer trusts in place of the (empty) shipped ones, and one it doesn't. */
const pinnedKey = signingKey();
const otherPinnedKey = signingKey();
const unpinnedKey = signingKey();

const signatureLine = (key: SigningKey, content: Buffer | string) =>
  `ed25519 ${key.id} ${sign(null, Buffer.from(content), key.privateKey).toString("base64")}\n`;

/** A copy of bootstrap-install.sh that trusts the given keys: their case entries spliced into trusted_key(). */
function installerTrusting(keys: readonly SigningKey[]): string {
  const entries = keys.map((key) => {
    const lines = key.publicKeyPem.trimEnd().split("\n");
    return `    ${key.id})\n      printf '%s\\n' ${lines.map((line) => `'${line}'`).join(" ")}\n      ;;\n`;
  });
  const original = readFileSync(bootstrapScript, "utf8");
  const spliced = original.replace("    *) return 1 ;;\n", `${entries.join("")}    *) return 1 ;;\n`);
  expect(spliced).not.toBe(original);
  const file = join(temporaryDirectory(), "bootstrap-install.sh");
  writeFileSync(file, spliced);
  return file;
}

interface PublishOptions {
  /** Whether it is the latest release; true when left out. */
  readonly latest?: boolean;
  /** The checksum SHA256SUMS lists for every tarball; the right one when left out. */
  readonly checksum?: string;
  readonly archs?: readonly string[];
  /** SHA256SUMS.sig for the SHA256SUMS; signed by the pinned key when left out, none when null. */
  readonly signature?: ((checksums: string) => string) | null;
  /** The text appended to SHA256SUMS before it is signed, to make it large. */
  readonly padding?: string;
}

/** A releases folder laid out as GitHub serves them: latest/download/ and download/v<version>/. */
class FakeReleases {
  readonly root = temporaryDirectory();
  readonly bin = temporaryDirectory();
  readonly log = join(temporaryDirectory(), "curl.log");

  constructor() {
    writeFileSync(join(this.bin, "curl"), fakeCurl);
    chmodSync(join(this.bin, "curl"), 0o755);
    writeFileSync(this.log, "");
  }

  publish(version: string, options: PublishOptions = {}): void {
    const folder = join(this.root, "download", `v${version}`);
    mkdirSync(folder, { recursive: true });
    const checksums = (options.archs ?? [arch, otherArch])
      .map((tarballArch) => {
        const name = `notlost-${version}-linux-${tarballArch}`;
        const tarball = packTarball(name);
        writeFileSync(join(folder, `${name}.tar.gz`), tarball);
        return `${options.checksum ?? createHash("sha256").update(tarball).digest("hex")}  ${name}.tar.gz\n`;
      })
      .join("")
      .concat(`${"e".repeat(64)}  install.sh\n`, options.padding ?? "");
    const signature = options.signature === undefined ? signatureLine(pinnedKey, checksums) : options.signature?.(checksums);
    const folders = [folder, ...((options.latest ?? true) ? [join(this.root, "latest", "download")] : [])];
    for (const target of folders) {
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "SHA256SUMS"), checksums);
      if (signature !== undefined) writeFileSync(join(target, "SHA256SUMS.sig"), signature);
    }
  }

  /** Replaces a published release's SHA256SUMS after it was signed. */
  tamper(version: string, change: (checksums: string) => string): void {
    for (const folder of [join(this.root, "download", `v${version}`), join(this.root, "latest", "download")]) {
      const file = join(folder, "SHA256SUMS");
      writeFileSync(file, change(readFileSync(file, "utf8")));
    }
  }

  /** The environment that puts the fake curl first on PATH and points it at this folder. */
  env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return {
      PATH: `${this.bin}:${process.env["PATH"] ?? ""}`,
      FAKE_RELEASES: this.root,
      FAKE_CURL_LOG: this.log,
      ...extra,
    };
  }

  requests(): string[] {
    return readFileSync(this.log, "utf8")
      .split("\n")
      .filter((line) => line !== "");
  }
}

function packTarball(name: string): Buffer {
  const staging = temporaryDirectory();
  mkdirSync(join(staging, name));
  // Not executable: the script runs it through bash, as the temporary folder may be on a noexec /tmp.
  writeFileSync(join(staging, name, "install.sh"), fakeInstaller, { mode: 0o644 });
  const archive = join(staging, "archive.tar.gz");
  expect(run("tar", ["--create", "--gzip", "--file", archive, "--directory", staging, name]).status).toBe(0);
  return readFileSync(archive);
}

/** Runs the script (a copy trusting the test keys, by default) with the arguments against the fake releases. */
function bootstrap(releases: FakeReleases, args: readonly string[], options: { script?: string; env?: NodeJS.ProcessEnv } = {}): Run {
  const script = options.script ?? installerTrusting([pinnedKey, otherPinnedKey]);
  return run("bash", [script, ...args], { env: releases.env(options.env) });
}

describe("the one-line installer (scripts/release/bootstrap-install.sh)", () => {
  let releases: FakeReleases;
  beforeEach(() => {
    releases = new FakeReleases();
  });

  it("is valid bash", () => {
    const checked = run("bash", ["-n", bootstrapScript]);
    expect(checked.stderr).toBe("");
    expect(checked.status).toBe(0);
  });

  it("downloads from this project's GitHub Releases", () => {
    expect(readRepoFile("scripts/release/bootstrap-install.sh")).toContain(`RELEASES_URL=${releasesUrl}\n`);
  });

  it("installs the latest release for this architecture, passing the installer's options through", () => {
    releases.publish("1.0.0", { latest: false });
    releases.publish("1.1.0");

    const result = bootstrap(releases, ["--listen", "127.0.0.1", "--yes"]);

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("SHA256SUMS is signed by a trusted key");
    expect(result.stdout).toContain(`Downloading NotLost 1.1.0 for linux-${arch}`);
    expect(result.stdout).toContain(`notlost-1.1.0-linux-${arch}.tar.gz matches SHA256SUMS`);
    expect(result.stdout).toContain("installer: --listen\ninstaller: 127.0.0.1\ninstaller: --yes\n");
  });

  it("installs the release given with --version, and doesn't pass --version on", () => {
    releases.publish("1.0.0", { latest: false });
    releases.publish("1.1.0");

    const result = bootstrap(releases, ["--version", "v1.0.0", "--yes"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Downloading NotLost 1.0.0 for linux-${arch}`);
    expect(result.stdout).toContain("installer: --yes\n");
    expect(result.stdout).not.toContain("installer: --version");
    // Each download is capped.
    expect(releases.requests()).toEqual(["SHA256SUMS 16384", "SHA256SUMS.sig 4096", `notlost-1.0.0-linux-${arch}.tar.gz 268435456`]);
  });

  it("downloads over HTTPS only, passing the cap to curl", () => {
    const folder = temporaryDirectory();
    const fake = `curl() { echo "curl $*" >"${folder}/args"; head -c 10 /dev/zero >"\${@: -2:1}"; }`;
    const ran = sourced(bootstrapScript, `${fake}; download ${releasesUrl}/SHA256SUMS.sig "${folder}/file" 4096`);
    expect(ran.status).toBe(0);
    const args = readFileSync(join(folder, "args"), "utf8");
    expect(args).toContain("--proto =https");
    expect(args).toContain("--max-filesize 4096");
  });

  it("stops on a file over the cap that curl downloaded whole, as older curl does without a Content-Length", () => {
    const folder = temporaryDirectory();
    const fake = `curl() { head -c 4097 /dev/zero >"\${@: -2:1}"; }`;
    const ran = sourced(bootstrapScript, `${fake}; download ${releasesUrl}/SHA256SUMS.sig "${folder}/SHA256SUMS.sig" 4096`);
    expect(ran.status).toBe(1);
    expect(ran.stderr).toContain("SHA256SUMS.sig is over 4096 bytes: not installing anything.");
  });

  it("returns curl's failure for its caller to name", () => {
    const folder = temporaryDirectory();
    const ran = sourced(bootstrapScript, `curl() { return 22; }; download ${releasesUrl}/x "${folder}/x" 4096`);
    expect(ran.status).toBe(22);
    expect(ran.stderr).toBe("");
  });

  it("stops, installing nothing, when SHA256SUMS was changed after it was signed", () => {
    releases.publish("1.1.0");
    // A swapped tarball with its own checksum: only the signature can tell.
    releases.tamper("1.1.0", (checksums) => checksums.replace(/^[0-9a-f]{64}/u, "f".repeat(64)));

    const result = bootstrap(releases, ["--yes"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`the signature of SHA256SUMS by key ${pinnedKey.id} doesn't verify`);
    expect(result.stdout).not.toContain("Downloading");
    expect(result.stdout).not.toContain("installer:");
  });

  it("stops when the signature is by a key id it doesn't know", () => {
    releases.publish("1.1.0", { signature: (checksums) => signatureLine(unpinnedKey, checksums) });

    const result = bootstrap(releases, ["--yes"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("SHA256SUMS.sig has no signature by a key this installer trusts");
    expect(result.stdout).not.toContain("installer:");
  });

  it("stops when the key id is a trusted one but the signature is by another key", () => {
    const forged = (checksums: string) =>
      `ed25519 ${pinnedKey.id} ${sign(null, Buffer.from(checksums), unpinnedKey.privateKey).toString("base64")}\n`;
    releases.publish("1.1.0", { signature: forged });

    const result = bootstrap(releases, ["--yes"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`by key ${pinnedKey.id} doesn't verify`);
    expect(result.stdout).not.toContain("installer:");
  });

  it("stops when the tarball doesn't match SHA256SUMS, running nothing", () => {
    releases.publish("1.1.0", { checksum: "0".repeat(64) });

    const result = bootstrap(releases, ["--yes"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`notlost-1.1.0-linux-${arch}.tar.gz doesn't match SHA256SUMS`);
    expect(result.stdout).not.toContain("installer:");
  });

  it("stops on an SHA256SUMS over its cap, before reading it", () => {
    releases.publish("1.1.0", { padding: `# ${"x".repeat(16384)}\n` });

    const result = bootstrap(releases, ["--yes"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("SHA256SUMS is over 16384 bytes: not installing anything.");
    expect(result.stdout).not.toContain("installer:");
  });

  it("stops on an SHA256SUMS.sig over its cap", () => {
    releases.publish("1.1.0", { signature: (checksums) => signatureLine(pinnedKey, checksums) + "#".repeat(4096) });

    const result = bootstrap(releases, ["--yes"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("SHA256SUMS.sig is over 4096 bytes: not installing anything.");
    expect(result.stdout).not.toContain("installer:");
  });

  it("stops on a tarball curl refuses as over the cap (exit 63)", () => {
    releases.publish("1.1.0");

    const result = bootstrap(releases, ["--yes"], { env: { FAKE_CURL_EXCEED: `notlost-1.1.0-linux-${arch}.tar.gz` } });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`notlost-1.1.0-linux-${arch}.tar.gz is over 268435456 bytes: not installing anything.`);
    expect(result.stdout).not.toContain("installer:");
  });

  it("stops when the release has no tarball for this architecture", () => {
    releases.publish("1.1.0", { archs: [otherArch] });

    const result = bootstrap(releases, []);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`the latest release has no tarball for linux-${arch}`);
  });

  it("stops when the release doesn't exist", () => {
    releases.publish("1.1.0");

    const result = bootstrap(releases, ["--version", "9.9.9"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("could not download SHA256SUMS of release 9.9.9");
  });

  it("refuses a version that isn't one", () => {
    const result = bootstrap(releases, ["--version", "1.0.0; rm -rf /"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("is not a version such as 1.2.3");
  });

  it("removes its temporary folder when it is done", () => {
    releases.publish("1.1.0");
    const temporary = temporaryDirectory();

    const result = bootstrap(releases, [], { env: { TMPDIR: temporary } });

    expect(result.status).toBe(0);
    expect(readdirSync(temporary)).toEqual([]);
  });

  it.skipIf(!installed("setsid"))("gives the installer no stdin when it is piped and there is no terminal", () => {
    releases.publish("1.1.0");
    // setsid leaves the run without a controlling terminal, so /dev/tty can't be opened.
    const result = run("setsid", ["--wait", "bash", installerTrusting([pinnedKey])], {
      env: releases.env(),
      input: "the rest of the piped script",
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("stdin: /dev/null");
  });

  it("stops when the release has no SHA256SUMS.sig, as one from before releases were signed", () => {
    releases.publish("1.0.0", { latest: false, signature: null });
    releases.publish("1.1.0");

    const result = bootstrap(releases, ["--version", "1.0.0"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("could not download SHA256SUMS.sig of release 1.0.0");
    expect(result.stdout).not.toContain("installer:");
  });

  it("skips a line by a key it doesn't trust beside one that verifies", () => {
    releases.publish("1.1.0", { signature: (checksums) => signatureLine(unpinnedKey, checksums) + signatureLine(pinnedKey, checksums) });

    const result = bootstrap(releases, ["--yes"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("installer: --yes");
  });

  it("stops when a trusted line fails, even beside one that verifies", () => {
    releases.publish("1.1.0", {
      signature: (checksums) => signatureLine(pinnedKey, checksums) + signatureLine(otherPinnedKey, `${checksums} `),
    });

    const result = bootstrap(releases, ["--yes"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`by key ${otherPinnedKey.id} doesn't verify`);
    expect(result.stdout).not.toContain("installer:");
  });

  it.each([
    ["an empty file", () => ""],
    ["no final newline", (checksums: string) => signatureLine(pinnedKey, checksums).trimEnd()],
    ["another algorithm", (checksums: string) => signatureLine(pinnedKey, checksums).replace("ed25519", "rsa")],
    ["a short signature", (checksums: string) => signatureLine(pinnedKey, checksums).replace("==\n", "\n")],
    ["a Windows line end", (checksums: string) => signatureLine(pinnedKey, checksums).replace("\n", "\r\n")],
    ["the same key twice", (checksums: string) => signatureLine(pinnedKey, checksums).repeat(2)],
    [
      "five lines",
      (checksums: string) =>
        [signingKey(), signingKey(), signingKey(), signingKey(), pinnedKey].map((key) => signatureLine(key, checksums)).join(""),
    ],
  ])("stops on a malformed SHA256SUMS.sig: %s", (_, signature) => {
    releases.publish("1.1.0", { signature });

    const result = bootstrap(releases, ["--yes"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("SHA256SUMS.sig is malformed");
    expect(result.stdout).not.toContain("installer:");
  });

  it.each(["OpenSSL 3.0.13 30 Jan 2024 (Library: OpenSSL 3.0.13 30 Jan 2024)", "OpenSSL 3.5.1 1 Jul 2025"])(
    "takes %j as openssl 3.0 or later",
    (version) => {
      expect(sourced(bootstrapScript, `check_openssl "${version}"`).status).toBe(0);
    },
  );

  it.each(["OpenSSL 1.1.1w  11 Sep 2023", "LibreSSL 3.3.6", ""])("refuses %j, which isn't openssl 3.0 or later", (version) => {
    const checked = sourced(bootstrapScript, `check_openssl "${version}"`);
    expect(checked.status).toBe(1);
    expect(checked.stderr).toContain("openssl 3.0 or later is needed");
  });

  it("trusts exactly the keys pinned in deploy/keys/release-signing/, inline", () => {
    const folder = "deploy/keys/release-signing";
    const pinned = pinnedKeyFiles();
    const inline = [...readRepoFile("scripts/release/bootstrap-install.sh").matchAll(/^ {4}([0-9a-f]{16})\)$/gmu)].map(
      (match) => `${match[1]}.pem`,
    );
    expect(inline.toSorted()).toEqual(pinned);
    for (const name of pinned) {
      const printed = sourced(bootstrapScript, `trusted_key ${name.replace(".pem", "")}`);
      expect(printed.status, name).toBe(0);
      expect(printed.stdout, name).toBe(readRepoFile(`${folder}/${name}`));
    }
    expect(sourced(bootstrapScript, `trusted_key ${"0".repeat(16)}`).status).toBe(1);
  });

  // No signing key exists yet; once the first is pinned, this test no longer applies.
  it.skipIf(pinnedKeyFiles().length > 0)("ships trusting no key, so it refuses every release", () => {
    releases.publish("1.1.0");

    const result = bootstrap(releases, ["--yes"], { script: bootstrapScript });

    expect(sourced(bootstrapScript, `trusted_key ${pinnedKey.id}`).status).toBe(1);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("SHA256SUMS.sig has no signature by a key this installer trusts");
    expect(result.stdout).not.toContain("installer:");
  });

  it.skipIf(!installed("openssl"))("verifies a signature made the way sign-checksums.ts makes it, with openssl", () => {
    // The real openssl and base64 against a signature by Node's crypto, as the sign job makes it.
    const folder = temporaryDirectory();
    const checksums = `${"a".repeat(64)}  install.sh\n`;
    writeFileSync(join(folder, "SHA256SUMS"), checksums);
    writeFileSync(join(folder, "SHA256SUMS.sig"), signatureLine(pinnedKey, checksums));
    const verified = sourced(
      installerTrusting([pinnedKey]),
      `verify_signature "${folder}/SHA256SUMS" "${folder}/SHA256SUMS.sig" "${folder}"`,
    );
    expect(verified.stderr).toBe("");
    expect(verified.status).toBe(0);
  });

  it("prints its help, naming the installer's options", () => {
    const result = sourced(bootstrapScript, "main --help");

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("--version VERSION");
    expect(result.stdout).toContain("--listen");
  });
});
