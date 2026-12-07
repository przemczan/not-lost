# 0004: Installer, updates and rollback

NotLost is installed with a one-line installer from a GitHub Release that verifies a signed checksum list, and is upgraded by running the installer again, with automatic rollback. Updating from the UI is deferred.

## Context

The user wants an installation script like not-unreachable's. Its installer checks a signed `SHA256SUMS` with pinned keys, installs releases side by side and keeps the previous one for rollback. Updating from the UI there needs a second root helper and a larger attack surface.

## Options weighed

- Installer: signed checksums verified with pinned keys; checksums only; a `.deb` package.
- Updates: re-run the installer, with UI updates deferred; the same plus UI updates in v1; no automatic rollback.

## Decision

- One-line install: `curl -fsSL https://github.com/przemczan/not-lost/releases/latest/download/install.sh | sudo bash`. It downloads `SHA256SUMS` and `SHA256SUMS.sig`, and stops unless the signature verifies (`openssl` 3.0 or later) with one of the ed25519 release signing keys it carries (an active key and a backup key). It then downloads the tarball for the architecture, checks it against the signed list, unpacks it and runs the tarball's own `install.sh`.
- Each release has a tarball per architecture (x64 and arm64), `SHA256SUMS` (which also lists `install.sh`), its signature and an SBOM. Downloading and verifying by hand stays possible and is documented.
- Supported hosts: Debian 12 or newer and Ubuntu 24.04 or newer (Proxmox VE included), systemd 252 or newer, glibc. Root through `sudo`.
- The installer installs the runtime Node needs (from the distribution or NodeSource, as not-unreachable does, and refuses to replace another major version), creates the service user, folders, config, master key, systemd units and the backup timer, and fails if a unit does not start. Host tools are in [0006](0006-layout-backups-and-host-tools.md).
- Releases live in `/opt/notlost/<version>`, each with its own installer and the signing keys it trusts. `current` links to the one in use.
- Upgrade: run the installer again, or `sudo notlost upgrade`. The new release is unpacked next to the old one, `current` is switched, units are replaced and the service restarts. The database is backed up before it is migrated. Config, key and data are left alone. The previous release is kept; older ones are removed.
- Rollback: if the new release fails to start, the installer rolls back to the previous release and restores the pre-migration database backup. `sudo notlost rollback` does the same by hand.
- Release signing and the release pipeline follow not-unreachable: `scripts/release/*` and `.github/workflows/release.yml` build the tarballs, `SHA256SUMS`, its signature and the SBOM, and sign with the release keys.
- Versioning: the first release is 0.1.0 (the maintainer tags `v0.0.0` on main first, so the first `feat` gives 0.1.0), and a `BREAKING CHANGE` footer after the NAS acceptance gives 1.0.0.
- Updating from the UI is not in v1. The UI may show the running version, but installing is done on the server.

## Consequences

- Release signing keys must be generated, kept offline and documented before the first release; replacing a lost key needs the backup key.
- Nothing checks `install.sh` itself unless the user compares it to the signed list; the docs show how.
- The release pipeline must build per-architecture tarballs, the checksum list, the signature and the SBOM.
- Adding UI updates later means another root helper; the layout allows it without change.

The installer's layout, units and rollback steps are in the [deployment spec](../deployment-spec.md); the user guide, with the maintainer checklist, is [install.md](../install.md).
