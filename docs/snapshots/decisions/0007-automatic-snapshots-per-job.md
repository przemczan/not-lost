# 0007: Automatic snapshots per job

Each sync job has an **Automatic snapshots** setting, on by default. With it off, a successful run of the job copies the files and ends: it takes no snapshot, prunes nothing and has no warning. Asked for by the user on 30 December 2026, for backups that change so much that their old versions take too much space.

This amends [0001](0001-engine-creation-and-naming.md) (a snapshot after each successful run) and [0005](0005-snapshots-per-dataset.md) (every run has a snapshot target).

## Context

A snapshot keeps every block that later runs delete or rewrite. For a job whose files change a lot, even the lowest retention policy holds a large share of the pool, and a policy can't be set to keep nothing.

## Options weighed

- Where the setting lives: on the job; on the dataset, beside its retention; both.
- Snapshots already taken when it goes off: they stay; the job's runs go on pruning them; they are removed with the change.
- Another job with the setting on that copies into the same dataset: allowed and explained; refused.

## Decision

- The setting is the job's: `automaticSnapshots` in the API, `sync_jobs.automatic_snapshots` in storage. It is on for a new job, for jobs that existed before it, for jobs imported from nas-sync, and for an API client that leaves it out.
- A run uses the value its job had when the run left the queue, as for the other settings ([sync 0003](../../sync/decisions/0003-runs-queue-and-overlap.md)), and stores it. A change during a run applies from the next one. A run stored without the value had it on.
- With it off, the run's steps leave out Snapshot and Pruning, its log says automatic snapshots are off, and the Run page gives that as the reason there is no snapshot.
- Snapshots already taken **stay**, and the job's runs no longer prune them. This follows [0005](0005-snapshots-per-dataset.md): a dataset is pruned only right after it is given an automatic snapshot. The user removes them by hand in Pool › Snapshots.
- Snapshots belong to a dataset, not to a job. When another job with the setting on has a target that covers this job's files, its runs still snapshot them, and prune there. Nothing is blocked; the setting's text says so.
- Manual snapshots aren't affected.

## Consequences

- Turning the setting off doesn't free space by itself: the space old snapshots hold comes back when they are removed.
- To keep a job's files out of every automatic snapshot, its folder needs a dataset that no other job's target covers.
- A mirrored deletion can't be undone from a snapshot for a job with the setting off, unless another job's or a manual snapshot holds the file.
