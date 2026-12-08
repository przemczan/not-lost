# NotLost docs

Index of the NotLost docs. Start here to find where a topic lives; every decision is recorded in exactly one doc under `docs/<domain>/`.

- [devices](devices/README.md): USB disks, their partitions and the ZFS pools on them: identity, power, pool import and export.
- [sync](sync/README.md): sync jobs (SMB share to a pool on a USB disk), runs, schedules and history.
- [snapshots](snapshots/README.md): listing, creating, removing and retaining ZFS snapshots.
- [browse](browse/README.md): browsing files in a pool, live and inside a snapshot.
- [platform](platform/README.md): how the app runs on the NAS host, root access, users, secrets and stack.
- design: the UI.
  - [design-system.md](design/design-system.md): the `@notlost/design-system` rules for the UI.
  - [screens.md](design/screens.md): the v1 screens, what each shows, their states and the navigation between them.

Each domain folder holds a `README.md` (purpose, decisions, open questions), a `spec.md` (what is decided) and, where the reference tool `nas-sync/` touches it, `research/nas-sync.md`.
