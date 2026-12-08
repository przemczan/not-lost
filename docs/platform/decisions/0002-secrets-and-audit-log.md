# 0002: Secrets and audit log

SMB credentials are encrypted at rest in the app's database with a key in a root-only key file on the host. Destructive actions are written to an append-only audit log in the database.

> Superseded in part by [0016](0016-guards-for-destructive-operations.md): the audit log also records wiping a disk, destroying a pool, a dataset or a zvol, shrinking a zvol and replacing a mirror disk, and each entry names its target by its identity (Disk, Pool, and in `detail` the fingerprint, GUID or full name) and what went.

## Context

`nas-sync` keeps SMB passwords in plain text in `config.json` (mode 600) and briefly in a temporary credentials file during a mount (see [research](../research/nas-sync.md)). NotLost also stores data in a database that may be copied or backed up, and it can destroy snapshots and data.

## Options weighed

- Secrets: encrypted in the database with a key file; plain text with file mode 600; a host credentials file per share that the app only references; encrypted with a key derived from the login password.
- Audit: an append-only database log; the normal application log only; none.

## Decision

- SMB passwords and other secrets are encrypted at rest in the database. The key lives in a key file on the host, readable by root only, outside the database.
- Destructive actions (snapshot, pool and sync-delete actions: deleting a sync job, and the files a mirror run deletes) are recorded in an append-only audit log in the database: who, what, when and result. Automatic snapshot prunes and mirror deletions are recorded under the admin account.

## Consequences

- Scheduled runs work unattended, because the key does not depend on a login.
- A copy of the database alone does not leak passwords; the key file must be backed up separately, and losing it means re-entering all credentials.
- The key file is `/etc/notlost/credentials/master.key`, owned by root with mode 0600 ([0006](0006-layout-backups-and-host-tools.md), [0003](0003-runtime-and-root-access.md)). Its format and the exact encryption are in the [helper spec](../helper-spec.md#secrets).
- Decrypted credentials reach `mount.cifs` through its environment (`USER` and `PASSWD`), never through a file or the command line. Only the helper decrypts, at `smb.mount`.
- Secrets are never returned by the API or written to logs.
- With a single user, "who" in the audit log is always the admin account.
- The app offers no way to edit or delete audit entries. Database triggers refuse every UPDATE and DELETE on the table.
- Audit entries are kept for good. Their times are UTC. Features write them only through the server's `audit.record(...)`, in the same flow as the action.
