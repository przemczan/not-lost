# 0008: Creating, renaming and destroying datasets

Create takes a name and nothing else. Rename and destroy warn about the sync jobs under the dataset and leave them as they are, and they move or delete the dataset's retention policies with it. Both are refused while a run uses the Pool or a browse session is open, and destroy needs a typed confirmation and is audit-logged. Decided for the Manage disk Initiative on 8 December 2026.

This settles what [sync 0008](../../sync/decisions/0008-jobs-on-a-pool.md) left open: what a renamed or destroyed dataset does to a job. It uses the file-system port of [platform 0015](../../platform/decisions/0015-file-system-port.md) and the guards and typed confirmations of [platform 0016](../../platform/decisions/0016-guards-for-destructive-operations.md). Datasets live in a Pool ([0006](0006-disks-pools-and-partitions.md)), and a Pool is woken and leased as [0007](0007-waking-leases-and-degraded-pools.md) says.

## Context

A sync job is a Pool and a folder, and the dataset a run copies into is worked out at run time ([sync 0008](../../sync/decisions/0008-jobs-on-a-pool.md)). Snapshots are taken per dataset, and retention can be set per dataset ([snapshots 0005](../../snapshots/decisions/0005-snapshots-per-dataset.md), [0006](../../snapshots/decisions/0006-snapshots-on-a-pool.md)). So renaming or destroying a dataset touches jobs, retention rows, runs and browse sessions, none of which ZFS knows about. The screen is in [screens.md](../../design/screens.md#pool--datasets).

## Options weighed

- Jobs under a renamed dataset: rewrite their folders to follow it; leave them and warn.
- Retention under a renamed or destroyed dataset: leave it; move it on a rename and delete it on a destroy.
- A run using the Pool: wait for it; refuse.
- A browse session on the Pool: refuse; end it first; end it only when asked.
- Create with properties: take them now; inherit everything now and add them with the later "Change dataset properties" work.
- Typed confirmation for a rename: ask; don't, as nothing is destroyed.

## Decision

### Create

- A create takes a **name only**. Every property is inherited. Properties come with the later "Change dataset properties" work.
- The parent must exist. The helper never runs `zfs create -p`.
- It is refused when the name is taken (`name-taken`), when the folder the dataset would mount on is a mount point (`target-in-use`), or when that folder is a directory that isn't empty (`folder-not-empty`). A new dataset never hides files.

### Sync jobs

- A job stays a Pool plus a folder and is **never rewritten**.
- Rename and Destroy **warn**. The warning lists every job whose folder falls in the dataset or below it, worked out with `resolveJobTarget`, the same code a run uses.
- The warning says each job keeps its folder, so its next run copies into a new folder at the old path, as [screens.md](../../design/screens.md#pool--datasets) says.
- Why: rewriting jobs would change, without a word, where a backup goes. A warning leaves the user in control, and the job can be edited by hand.

### Retention

- A **rename** moves the `dataset_retention` rows of the dataset and of those below it to the new path. A stale row already at the target path is replaced.
- A **destroy** deletes those rows, so a later dataset with the same name doesn't pick up an old policy.
- Rows are matched by path parts, never as a text prefix: `docs` doesn't match `docs-old`.

### Runs

- Rename and destroy are refused while a run uses the Pool (`run-active`).
- Queued runs are left alone. Run history keeps the old names, as it copies the names it needs when a run is queued ([sync 0008](../../sync/decisions/0008-jobs-on-a-pool.md)).

### Browse

- Rename and destroy are refused while the Pool has a browse session (`browse-open`), unless the request sends `endBrowsing: true`, which ends the session first.
- An old `dataset=` link then lands on the existing "Dataset no longer in the Pool" state.

### Rename

- It stays inside the Pool: `zfs rename <name> <newName>`, never `-f`, `-r` or `-p`. A dataset can't move below itself.
- Child datasets, zvols and snapshots move with it.
- The root dataset can't be renamed (`root-dataset`).
- The folder of the new path gets the same mount-path check as a create.
- There is **no typed confirmation**: a rename destroys nothing.

### Destroy

- `zfs destroy -r <name>`, never `-R` or `-f`. The root dataset is never destroyed here; that is destroying the Pool ([platform 0016](../../platform/decisions/0016-guards-for-destructive-operations.md)).
- It needs the typed confirmation of [platform 0016](../../platform/decisions/0016-guards-for-destructive-operations.md#typed-confirmations). The phrase is the dataset's full name. The preview lists every dataset, zvol and snapshot that goes, and the bytes freed.
- It writes a `dataset-destroy` audit entry with the Pool, its Disks, the full name, what went, the confirmation id and the outcome. The entry is written whenever the helper ran the command, whether it succeeded or failed. A refusal before any command writes none.

### Shared pieces

- `confirmation.issue` and `POST /api/confirmations` take an `operation` from an enum, and build the preview from a table keyed by operation. Only `dataset.destroy` is in it now. "Prepare a disk" and the zvols work add their entries.

## Consequences

- A rename or destroy can leave a job pointing at a folder that is no longer its own dataset. The job still runs, into a plain folder of the parent dataset, and the user was told so first.
- A new dataset never covers files that were already in its folder.
- Retention never outlives its dataset, and it follows a rename.
- A user with the Pool open in Files has to agree to be sent out before a rename or destroy goes ahead.
- Properties and zvols come later, and reuse the same guards and the same confirmation table.
