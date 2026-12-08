# Installing NotLost

How to install, upgrade and roll back NotLost on the NAS host, and how a maintainer prepares releases. What the installer lays out, and why, is in the [deployment spec](deployment-spec.md); the decisions are [0004](decisions/0004-installer-updates-and-rollback.md) and [0006](decisions/0006-layout-backups-and-host-tools.md). This file ships in the release tarball as `docs/install.md`.

## What you need

- Debian 12 or newer, Ubuntu 24.04 or newer, or Proxmox VE 8 or newer, on x86-64 or arm64, with systemd 252 or newer and glibc.
- Root, through `sudo`.
- `openssl` 3.0 or newer, `curl` and `tar` for the one-line installer.
- Node 24.11 or newer at `/usr/bin/node`, or none at all: the installer installs Node 24 from NodeSource. It refuses to replace another major version.
- ZFS 2.1 or newer if you want to use pools. The installer only checks for it and warns; it never installs or upgrades ZFS.

The installer installs `rsync`, `cifs-utils`, `hdparm`, `smartmontools`, `gdisk`, `openssl`, `curl` and `ca-certificates` with `apt`.

Disk preparation runs `sgdisk` (from `gdisk`), `wipefs` and `lsblk` (from `util-linux`) and `udevadm` (from `udev`). Only `gdisk` is new to most hosts; the others come with Debian.

NotLost uses only `smartctl` from `smartmontools`. The Debian package also enables its own `smartd` service. Its default `-n standby` keeps it from spinning up a sleeping disk, and NotLost doesn't depend on it, so you can disable it with `systemctl disable --now smartmontools` if you don't want it.

## Install

```sh
curl -fsSL https://github.com/przemczan/not-lost/releases/latest/download/install.sh | sudo bash
```

The script downloads `SHA256SUMS` and `SHA256SUMS.sig`, stops unless the signature verifies with one of the release signing keys it carries, downloads the tarball for your architecture, checks it against the signed list, unpacks it and runs the tarball's own `install.sh`.

Options go after `bash -s --`:

```sh
curl -fsSL https://github.com/przemczan/not-lost/releases/latest/download/install.sh | sudo bash -s -- --version 0.1.0 --listen 192.168.1.20 --yes
```

- `--version VERSION`: install that release instead of the latest.
- `--listen ADDRESS`: the LAN address NotLost binds. Without it the installer asks, and offers the address of the default route's interface. `--yes` takes that default without asking.
- `--yes`: take the defaults instead of asking.

When it ends, set the admin password:

```sh
sudo notlost reset-admin
```

then open `http://<address>:8480`.

## Download and verify by hand

The one-line installer cannot vouch for itself. To check everything yourself, download `SHA256SUMS`, `SHA256SUMS.sig`, the tarball and `install.sh` from the [release page](https://github.com/przemczan/not-lost/releases), then:

```sh
# The signature file has one line per key: "ed25519 <key id> <base64 signature>".
# Pick the line of a key you trust, decode it, and verify it with that key's public key
# (deploy/keys/release-signing/<key id>.pem in the repository).
grep '^ed25519 <key id> ' SHA256SUMS.sig | cut -d' ' -f3 | base64 --decode >SHA256SUMS.raw-signature
openssl pkeyutl -verify -pubin -inkey <key id>.pem -rawin -in SHA256SUMS -sigfile SHA256SUMS.raw-signature

# Then check the files against the signed list.
sha256sum --check --ignore-missing SHA256SUMS

tar -xzf notlost-<version>-linux-<x64|arm64>.tar.gz
sudo ./notlost-<version>-linux-<x64|arm64>/install.sh
```

`SHA256SUMS` lists `install.sh` too, so the check covers the one-line installer.

## Where things are

Config and the key are in `/etc/notlost`, data and backups in `/var/lib/notlost`, the releases in `/opt/notlost`, logs in the journal (`journalctl -u notlost`, `journalctl -u notlost-helper`). The full table, with owners and modes, is in the [deployment spec](deployment-spec.md). `/etc/notlost/config.env` is written once, on the first install, and never overwritten: edit it and `sudo systemctl restart notlost` to change the address, port or log level.

## Upgrade and roll back

Run the installer again, or:

```sh
sudo notlost upgrade [--version 0.2.0]
```

The new release is unpacked next to the old one, the database is backed up before it is migrated (`pre-migration-*.sqlite`), `current` is switched and the services restart. The installer then waits up to 60 seconds for `/api/health` to answer.

**An upgrade restarts the helper, which cancels runs in progress.** The sync marks them interrupted ([sync 0005](../sync/decisions/0005-failures-cancel-and-notices.md)); start them again afterwards, or let their schedules do it. Upgrade between runs.

If the new release does not start, the installer rolls back by itself: it restores the pre-migration backup, switches back to the previous release and exits with an error pointing at `journalctl -u notlost`. The release in use and the one before it are kept; older ones are removed after a successful upgrade.

To go back by hand:

```sh
sudo notlost rollback
```

It switches to the release the last upgrade replaced and restores the newest pre-migration backup made by that upgrade. **Anything the database recorded since that upgrade is lost.** It refuses when there is no previous release, and after a rollback (automatic or by hand) until the next upgrade.

## The notlost command

`sudo notlost <subcommand>` manages the install. It runs as root only; why, and how it keeps root away from the database and the key, is in [0005](decisions/0005-management-command.md).

| Subcommand                                          | What it does                                                                                                                                       |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`                                            | Version, services, helper, backup timer, health, master key, newest backup and host tools. Exits 1 on a problem.                                   |
| `setup`                                             | Installs a missing `rsync`, `cifs-utils`, `hdparm`, `smartmontools` or `gdisk`, puts owners and modes back, enables the units, then runs `doctor`. |
| `doctor`                                            | The same checks, reported only. Exits 1 on a problem.                                                                                              |
| `backup`                                            | Backs up the database and `config.env` now.                                                                                                        |
| `restore <file>`                                    | Puts a backup back as the database.                                                                                                                |
| `upgrade [--version <v>]`                           | Installs the latest or the given release.                                                                                                          |
| `rollback`                                          | Returns to the previous release and the pre-migration database.                                                                                    |
| `reset-admin`                                       | Sets a new admin password.                                                                                                                         |
| `migrate-nas-sync <config.json> [--crontab <file>]` | Imports a `nas-sync` config and its schedules.                                                                                                     |
| `uninstall [--purge]`                               | Removes the app. Keeps config, key and data unless `--purge`.                                                                                      |
| `logs [journalctl options]`                         | Wraps `journalctl` for the NotLost units.                                                                                                          |

What `setup` and `doctor` check, and what `uninstall` removes, is in the [deployment spec](deployment-spec.md#notlost-setup-doctor-and-uninstall).

**Restore.** Give the name of a file in `/var/lib/notlost/backups`, or a path to a file, which is copied there:

```sh
sudo notlost restore notlost-20261207T101500Z.sqlite
```

The backup is checked first (a sound SQLite file, not from a newer NotLost); a bad one is refused and the service keeps running. Otherwise the service is stopped, the current database is kept as `pre-restore.sqlite`, the backup is put in its place and the service starts again. To undo a restore, restore `pre-restore.sqlite`. The key is not in a backup: a restore on a new server needs your copy of `master.key` too.

**Move `nas-sync` over.** Attach the disks first: only attached disks are imported.

```sh
sudo notlost migrate-nas-sync /home/me/nas-sync/config.json
```

It reads root's crontab for the lines tagged `# nas-sync-device:<id>`; `--crontab <file>` reads another file. It backs up the database, stops the web service while it imports, and prints what was imported, what was not, and what to set up by hand. Run it again after attaching a missing disk. Nothing in `config.json` or the crontab changes, so delete the old plaintext passwords and crontab lines yourself afterwards. What it imports is in [sync 0007](../sync/decisions/0007-nas-sync-import.md).

**Uninstall.**

```sh
sudo notlost uninstall           # keeps /etc/notlost and /var/lib/notlost
sudo notlost uninstall --purge   # also deletes config, key, data and the service user
```

`--purge` is final: it asks you to type `purge notlost`, and refuses without a terminal.

**Logs.** Options go to `journalctl`:

```sh
sudo notlost logs -f
sudo notlost logs --since "1 hour ago"
```

## Back up the master key

`/etc/notlost/credentials/master.key` encrypts the SMB passwords in the database. The daily backups in `/var/lib/notlost/backups` do not contain it. **Keep a copy of the key somewhere apart from the backups**, such as a password manager. Without it, secrets in a backup cannot be recovered and the SMB credentials must be entered again.

The installer makes the key once and never touches it again. Copy the backups off the server by your own means.

## Maintainer checklist

Before the first release, once:

1. **Generate the release signing keys:** one active key and one backup key, kept offline.
   ```sh
   node scripts/release/generate-signing-key.ts
   ```
   It prints the key id, the private key (for the secret) and the public key.
2. **Pin the public keys.** Save each as `deploy/keys/release-signing/<key id>.pem`, and add each to `trusted_key()` in `scripts/release/bootstrap-install.sh` (the same PEM, inline). A test fails while the two differ. Until then the installer trusts no key and `build-tarball.sh` refuses to build.
3. **Create the `release-signing` environment** on GitHub: deployment branches limited to `main`, with a required reviewer. Add the secret `RELEASE_SIGNING_KEY` (the active private key) to it; `RELEASE_SIGNING_KEY_PREVIOUS` is optional, for a key being retired.
4. **Tag `v0.0.0` on main.** semantic-release has no setting for the first version, so the first `feat` after this tag gives 0.1.0. After the NAS acceptance, a commit with a `BREAKING CHANGE` footer gives 1.0.0.
5. **Last, set the repository variable `RELEASES_ENABLED` to `true`.** Pushes to main, and manual runs of the Release workflow with the dry run unticked, release only then. A manual dry run (`workflow_dispatch`, the default) works without it, once the keys are pinned (step 2), since its build refuses without them.

The repository must be public: the one-line installer downloads the release assets and nothing signs it in, so a private repository answers 404 to every download.

The arm64 tarball is built on GitHub's `ubuntu-24.04-arm` runner, which depends on the repository's visibility and plan. If it is not available, the build fails; ask for x64 only and change [0004](decisions/0004-installer-updates-and-rollback.md) with it.

### Rotating keys

Add the new key's public file and inline entry, keep the old one for a release or two so older installers still verify, and put the old private key in `RELEASE_SIGNING_KEY_PREVIOUS` while both sign. Installers carry the keys they were published with, so a release signed only by a new key needs users to fetch a newer `install.sh`; they get it the same way as before. A lost or leaked active key is replaced with the offline backup key.
