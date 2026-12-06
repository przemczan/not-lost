# 0002: Retention and pruning

Each disk keeps automatic snapshots by counts of days, weeks and months (defaults 7, 4, 6). The app prunes after each automatic snapshot and never prunes manual, held or foreign snapshots.

## Context

sanoid expresses retention as counts per kind and destroys older snapshots without asking, which is irreversible ([sanoid](../research/sanoid.md)). The app now owns pruning ([0001](0001-engine-creation-and-naming.md)).

## Options weighed

- Counts of daily, weekly and monthly snapshots; keep the last N; keep for N days.
- Mapping: newest snapshot per period; also keep everything younger than 24 hours.

## Decision

- Each disk has a retention policy with three counts: days `D`, weeks `W`, months `M`. Defaults 7, 4 and 6. It is stored in the app's database ([platform 0010](../../platform/decisions/0010-persistence.md)).
- Pruning considers only snapshots named `notlost-auto-` without a hold. A snapshot being viewed in browse is skipped and considered again at the next prune ([browse 0002](../../browse/decisions/0002-waking-leases-and-open-streams.md)). It keeps the newest of them in each of the last `D` UTC days, `W` ISO weeks and `M` calendar months, counted back from now, and destroys the rest. A snapshot kept by any of the three is kept.
- Pruning runs right after each automatic snapshot, while the disk is awake. It never runs without a snapshot just taken, and never on a sleeping disk.
- Before it destroys, the app lists the candidates with `zfs destroy -nvp` and then destroys them with `zfs destroy -r <pool>@a,b,c`; it never uses `-R`. A destroy that fails (a clone, a hold set meanwhile, busy) is reported per snapshot and pruning goes on.
- Saving a policy that would remove existing snapshots shows the list and the space freed, and asks for confirmation; the removal itself happens at the next automatic snapshot.
- Manual snapshots are never pruned.

## Consequences

- Several runs a day count as one day's snapshot; the newest wins.
- Lowering a count is the only way to lose history without a click on a snapshot, and it is confirmed.
- Pruning is slower on a busy USB disk; it runs inside the run's lease, so the disk does not sleep during it.
