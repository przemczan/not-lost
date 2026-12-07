#!/bin/bash
# Builds notlost-<version>-linux-<arch>.tar.gz for this machine's architecture (the native modules,
# better-sqlite3 and @node-rs/argon2, are built for it), after `pnpm install`. It builds the server
# (and what it needs: the helper, the web app, the packages) and refuses when no signing key is
# pinned in deploy/keys/release-signing/, as no installer would trust the release. The release
# workflow runs it on each architecture; the install workflow runs it to install from.
#
#   build-tarball.sh <version> <out dir> [--no-sbom]
set -euo pipefail

# Pinned, as every tool the release runs.
readonly CDXGEN=@cyclonedx/cdxgen@12.9.3

(($# == 2 || $# == 3)) || {
  printf 'usage: build-tarball.sh <version> <out dir> [--no-sbom]\n' >&2
  exit 2
}
version="$1" out="$2" sbom=true
[[ "${3:-}" != --no-sbom ]] || sbom=false
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-+][0-9A-Za-z.-]+)?$ ]] || { echo "error: \"$version\" is not a version such as 1.2.3" >&2; exit 1; }
case "$(uname -m)" in
  x86_64) arch=x64 ;;
  aarch64) arch=arm64 ;;
  *) echo "error: no release for $(uname -m)" >&2; exit 1 ;;
esac
ldd --version 2>&1 | grep -qiE 'glibc|gnu libc' || { echo "error: releases are built on glibc" >&2; exit 1; }

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
shopt -s nullglob
signing_keys=("$repo"/deploy/keys/release-signing/*.pem)
shopt -u nullglob
((${#signing_keys[@]} > 0)) || { echo "error: deploy/keys/release-signing/ holds no key; a release no installer trusts is not built" >&2; exit 1; }
name="notlost-$version-linux-$arch"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT

cd "$repo"
# The server's dist/ (main.js, cli.js and the web app it serves) and the helper's, with what they need.
pnpm --filter '@notlost/server...' build
pnpm --filter @notlost/server deploy --prod "$work/server"
pnpm --filter @notlost/helper deploy --prod "$work/helper"
# The server reports its version from its package.json.
# shellcheck disable=SC2016 # JavaScript, not shell.
node -e 'const fs = require("node:fs"); const [file, version] = process.argv.slice(1);
  const manifest = JSON.parse(fs.readFileSync(file, "utf8")); manifest.version = version;
  fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);' "$work/server/package.json" "$version"
sbom_file=""
if "$sbom"; then
  # The SBOM describes what the tarball ships: server/ and helper/, which hold production
  # dependencies only (--required-only would drop most of them, as cdxgen reads pnpm's deploy tree as
  # optional). Scanned from their parent folder, so one SBOM lists both.
  pnpm dlx "$CDXGEN" --type js --spec-version 1.6 --output "$work/sbom.cdx.json" "$work"
  sbom_file="$work/sbom.cdx.json"
fi
"$repo/scripts/release/assemble-bundle.sh" "$work/server" "$work/helper" \
  "$version" "$arch" "$work/$name" ${sbom_file:+"$sbom_file"}

mkdir -p "$out"
# Owned by root in the archive, in a stable order, so the tarball doesn't carry the builder's ids.
# pax, as GNU tar's default writes long node_modules paths as GNU entries; the pax headers leave out
# atime and ctime to stay stable.
tar --create --gzip --file "$out/$name.tar.gz" --directory "$work" --format=pax \
  --pax-option=exthdr.name=%d/PaxHeaders/%f,delete=atime,delete=ctime \
  --owner=0 --group=0 --numeric-owner --sort=name "$name"
printf '%s\n' "$out/$name.tar.gz"
