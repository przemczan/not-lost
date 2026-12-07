#!/bin/bash
# Lays out the release tarball's folder (docs/platform/install.md):
#
#   install.sh  bootstrap-install.sh  server/  helper/  deploy/  release-signing-keys/
#   docs/install.md  VERSION  ARCH  [sbom.cdx.json]
#
# server/ is the server's `pnpm deploy --prod` folder and helper/ the helper's; each holds its built
# dist/. install.sh is deploy/install.sh, the installer the tarball carries; it copies
# bootstrap-install.sh, the one-line installer, into the installed release. deploy/ holds what
# install.sh installs, and release-signing-keys/ the public keys this release trusts
# (deploy/keys/release-signing/). build-tarball.sh calls it after the build; the tests call it with
# stand-in folders (and NOTLOST_SOURCE_ROOT, a stand-in for the repository).
#
#   assemble-bundle.sh <server dir> <helper dir> <version> <x64|arm64> <out dir> [sbom.cdx.json]
set -euo pipefail

(($# == 5 || $# == 6)) || {
  sed -n '14p' "$0" >&2
  exit 2
}
server_dir="$1" helper_dir="$2" version="$3" arch="$4" out="$5" sbom="${6:-}"
repo="${NOTLOST_SOURCE_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)}"

[[ -f "$server_dir/dist/main.js" ]] || { echo "error: $server_dir/dist/main.js is missing" >&2; exit 1; }
[[ -f "$server_dir/dist/cli.js" ]] || { echo "error: $server_dir/dist/cli.js is missing" >&2; exit 1; }
[[ -f "$helper_dir/dist/main.js" ]] || { echo "error: $helper_dir/dist/main.js is missing" >&2; exit 1; }
[[ "$arch" == x64 || "$arch" == arm64 ]] || { echo "error: the architecture must be x64 or arm64" >&2; exit 1; }
shopt -s nullglob
signing_keys=("$repo"/deploy/keys/release-signing/*.pem)
shopt -u nullglob
((${#signing_keys[@]} > 0)) || { echo "error: deploy/keys/release-signing/ holds no key; a release no installer trusts is not built" >&2; exit 1; }
for file in deploy/install.sh docs/platform/install.md scripts/release/bootstrap-install.sh deploy/keys/nodesource-deb.asc; do
  [[ -f "$repo/$file" ]] || { echo "error: $repo/$file is missing" >&2; exit 1; }
done
[[ ! -e "$out" ]] || { echo "error: $out exists already" >&2; exit 1; }

umask 022
mkdir -p "$out/deploy/keys" "$out/docs"
cp -R -- "$server_dir" "$out/server"
cp -R -- "$helper_dir" "$out/helper"
mkdir "$out/release-signing-keys"
install -m 0644 "${signing_keys[@]}" "$out/release-signing-keys/"
install -m 0755 "$repo/deploy/install.sh" "$out/install.sh"
install -m 0755 "$repo/scripts/release/bootstrap-install.sh" "$out/bootstrap-install.sh"
for folder in bin lib systemd sysusers; do
  [[ -d "$repo/deploy/$folder" ]] || { echo "error: $repo/deploy/$folder is missing" >&2; exit 1; }
  cp -R -- "$repo/deploy/$folder" "$out/deploy/$folder"
done
install -m 0644 "$repo/deploy/keys/nodesource-deb.asc" "$out/deploy/keys/nodesource-deb.asc"
install -m 0644 "$repo/docs/platform/install.md" "$out/docs/install.md"
printf '%s\n' "$version" >"$out/VERSION"
printf '%s\n' "$arch" >"$out/ARCH"
[[ -z "$sbom" ]] || install -m 0644 "$sbom" "$out/sbom.cdx.json"
