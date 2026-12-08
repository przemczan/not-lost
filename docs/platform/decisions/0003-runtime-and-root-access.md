# 0003: Runtime and root access

NotLost runs as a native, hardened systemd service under its own unprivileged user. Operations that need root go through a small root helper daemon on a Unix socket that runs only an allow-listed set of typed operations.

> Superseded in part by [0015](0015-file-system-port.md) and [0016](0016-guards-for-destructive-operations.md): the allow-list gains pool, dataset, zvol and disk-preparation operations, and the `zpool.*` operations and the dataset ones of `zfs.*` are renamed `pool.*` and `dataset.*`. Every destructive target is checked again by the helper (a managed USB disk or one being prepared, never an internal disk, a system pool or anything mounted), and the most destructive operations need a typed confirmation the helper issues and checks.

## Context

`nas-sync` runs everything as root through `sudo` (see [research](../research/nas-sync.md)). NotLost is a web app on a LAN, so a bug in sign-in or path handling must not become root on the NAS. The host operations that need root are USB bind and unbind in sysfs, `zpool` and `zfs`, `mount.cifs` and `umount`, and `rsync` reading the SMB mount into the pool. The model is not-unreachable, which runs unprivileged and reaches root through small helpers.

## Options weighed

- Runtime: native systemd service; privileged Docker or Podman container with `/sys`, `/dev` and ZFS access; native service also supported inside a Proxmox LXC.
- Privilege: unprivileged web process plus a root helper with an allow-list; the whole app as root; unprivileged web process plus a sudoers allow-list.
- Transport: root helper daemon on a Unix socket; one short-lived root systemd unit per operation started through polkit; `sudo` calls to a helper command.
- Secret decryption: only the helper; the web process, passing the password to the helper; the web process asking the helper to decrypt.

## Decision

- The backend is a native systemd service with its own service user, no shell, and a hardened unit (sandboxing as strict as the service allows). No container.
- The web process is unprivileged. It never runs a root operation itself.
- A root helper daemon (`notlost-helper`) listens on a Unix socket owned by a systemd socket unit. Only the service user can connect. Each request is JSON that names one operation from a fixed allow-list, with typed arguments.
- The helper validates every argument itself and does not trust the web process: pool and dataset names, USB device IDs and mount points are checked against what the host reports, and paths must be under the NotLost mount root. Anything not on the allow-list is refused.
- The allow-list covers: USB bind and unbind, `zpool` import and export, `zfs` mount, unmount, snapshot, hold, release and destroy, read-only file listing and streaming for browsing ([browse 0001](../../browse/decisions/0001-reading-files-through-the-helper.md)), SMB mount and unmount, and `rsync` runs, with progress and cancel over the socket. The exact operations and argument rules are left to the stack Task.
- Only the helper decrypts SMB passwords. The web process sends a share ID; the helper reads the encrypted row from the database (read-only) and the key file, and passes the credentials to `mount.cifs` without writing them to disk or logs.

## Consequences

- A compromised web process can only ask for allow-listed operations on known targets; it cannot read the key or the SMB passwords, and it cannot run arbitrary commands.
- The allow-list and the argument checks are security code and need their own tests. Adding a host operation means adding it to the helper.
- The helper has to read the database and decrypt secrets, so it shares the schema and decryption code with the web process.
- A long-running `rsync` is owned by the helper, so it survives a web service restart and can be cancelled through the socket.
- Scheduled runs go through the same socket. Who triggers them when the web service is down is an open question for the stack Task.
- [0002](0002-secrets-and-audit-log.md) is kept: the key file stays root-only.
