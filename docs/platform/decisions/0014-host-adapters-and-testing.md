# 0014: Host adapters and testing

Host access sits behind small ports per area (USB, ZFS, SMB, rsync) in `packages/host`, with real adapters and in-memory fakes. Everything except the real adapters is tested without hardware.

> Superseded in part by [0015](0015-file-system-port.md): pools, datasets, zvols, their properties, pool status and scrub go through a file-system-neutral `FileSystemPort` with ZFS as its only implementation, and wiping and partitioning a disk through a `DiskPreparationPort`. `ZfsPort` keeps only what is ZFS-only: snapshots, holds, user and ZFS-only properties.

## Context

NotLost drives USB power, ZFS pools, CIFS mounts and `rsync`, which CI cannot reach. [0003](0003-runtime-and-root-access.md) has the helper run them as root.

## Options weighed

- Ports per host area with real adapters and fakes.
- One `HostPort` interface for everything.
- No ports; mock `child_process` in tests.
- Tests: fixtures and fakes only; or everything on a privileged CI machine with real ZFS.

## Decision

- Ports `UsbPort`, `ZfsPort`, `SmbPort` and `RsyncPort` are TypeScript interfaces in `packages/host`. Domain code in `core` and `server` depends on them, never on a CLI.
- Real adapters run the host tools through one command runner: argv arrays, no shell, with timeouts and cancellation. The in-memory fakes are in the same package. Only the helper wires the real adapters; the server reaches them through the helper socket ([0013](0013-helper-protocol.md)).
- Tests, in layers:
  1. Unit tests of argument building and output parsing, using recorded CLI output as fixtures.
  2. Contract tests shared by the fake and the real adapter of each port.
  3. Real ZFS tests on file-backed pools (`zpool create` on sparse files), in a separate Vitest project. They run only on a host with ZFS and root, started by their own command, never by `pnpm test`.
  4. USB power, sysfs and CIFS are a manual checklist on real hardware.

## Adapter conventions

- `@notlost/host` exports the port interfaces, shared errors and result types. The real adapters and the command runner come from `@notlost/host/real`, the fakes from `@notlost/host/fakes`. Only the helper imports `/real`. The contract suites live in `src/contract` and are used by this package's own tests.
- The runner starts every command with `shell: false` and an environment holding only `PATH=/usr/sbin:/usr/bin:/sbin:/bin` and what the adapter passes (the SMB credentials). On a timeout or cancel it sends SIGTERM, then SIGKILL after a 5 s grace period. It never logs the environment.
- Real ZFS tests run with `pnpm test:zfs` (root script, forwarding to `pnpm --filter @notlost/host test:zfs`). Their global setup refuses to start without root and `zpool`, and they create only pools named `notlost-test-<random>` on files in a temporary directory.

## Consequences

- `pnpm test` runs without root, ZFS or a USB disk.
- A fake must pass the same contract tests as the real adapter, so it cannot drift silently.
- Adding a host operation means a port method, a real adapter, a fake and contract tests.
- What only a manual checklist covers (USB, CIFS) is the main residual risk.
