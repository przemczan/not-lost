# 0002: Retention and pruning

Each disk keeps automatic snapshots by counts of days, weeks and months (defaults 7, 4, 6). The app prunes after each automatic snapshot and never prunes manual, held or foreign snapshots.

> Amended by [0005](0005-snapshots-per-dataset.md): a policy also counts years (default 0); each dataset may have its own policy, inherited from its nearest parent and then the disk's; pruning runs per dataset over the run's target and destroys `<dataset>@<name>` without `-r`.

> Superseded in part by [0006](0006-snapshots-on-a-pool.md): where this says "disk" for what holds snapshots, a retention policy, a queue or a scope, read **pool**; the disk's policy is the pool's, and the whole-disk scope is the whole-pool scope.

## Context

sanoid expresses retention as counts per kind and destroys older snapshots without asking, which is irreversible ([sanoid](../research/sanoid.md)). The app now owns pruning ([0001](0001-engine-creation-and-naming.md)).

## Options weighed

- Counts of daily, weekly and monthly snapshots; keep the last N; keep for N days.
- Mapping: newest snapshot per period; also keep everything younger than 24 hours.

## Decision

- Each disk has a retention policy with three counts: days `D`, weeks `W`, months `M`. Defaults 7, 4 and 6. It is stored in the app's database ([platform 0010](../../platform/decisions/0010-persistence.md)). Each count is 0 to 999, and at least one must be 1 or more, so the snapshot just taken is always kept. _Amended by [0005](0005-snapshots-per-dataset.md):_ a fourth count, years `Y` (default 0), and a policy per dataset that inherits from its parent and then the disk.
- Pruning considers only snapshots named `notlost-auto-` without a hold. A snapshot being viewed in browse is skipped and considered again at the next prune ([browse 0002](../../browse/decisions/0002-waking-leases-and-open-streams.md)). It keeps the newest of them in each of the last `D` UTC days, `W` ISO weeks and `M` calendar months that hold one, and destroys the rest. A snapshot kept by any of the three is kept.
- Periods count back from the newest candidate's, and only periods that hold a candidate count: day 1 is the newest candidate's UTC date, day 2 the next older UTC date with a candidate, and so on; weeks (ISO, Monday to Sunday, UTC) and UTC months the same way. _Amended:_ periods used to count back from now, so a rotation disk back after months on a shelf lost all its history but the snapshot just taken; days, weeks or months without a snapshot now use up no count. When any snapshot of the pool is dated more than an hour after now, the clock was likely set back (a NAS booting before its time sync), so the snapshot just taken would be the oldest and go first; the prune is skipped with `prune-failed` and nothing is destroyed. Held snapshots of any tag are not candidates, so they neither go nor take a period's place.
- Pruning runs right after each automatic snapshot, while the disk is awake. It never runs without a snapshot just taken, and never on a sleeping disk.
- Before it destroys, the app runs the dry run (`zfs destroy -nvp`, per name and one combined for the space, [0003](0003-protection-and-removal.md)) and logs it on the run. It then destroys the names that passed one after another, one command each, never as parallel helper calls, inside the Snapshots module's per-disk queue; it never uses `-R`. This amends the single combined destroy: one command per snapshot keeps ZFS's own message for each. _Amended by [0005](0005-snapshots-per-dataset.md):_ pruning runs per dataset over the run's target, under each dataset's effective policy, and each command is `zfs destroy <pool/dataset>@<name>`, never `-r` or `-R`. A destroy that fails (a clone, a hold set meanwhile, busy) is logged for its snapshot and pruning goes on. At most 500 names go per prune, oldest first; the rest wait for the next one.
- Each prune that destroys, or tries to, writes one `snapshot-prune` audit entry with every name and its result.
- Saving a policy that would remove existing snapshots shows the list and the space freed, and asks for confirmation; the removal itself happens at the next automatic snapshot. The server refuses a save that lowers any count without that confirmation (409 `confirmation-required`). The policy can be edited while the disk is asleep; the list then can't be shown, and the dialog says so.
- Manual snapshots are never pruned.

## Consequences

- Several runs a day count as one day's snapshot; the newest wins.
- Lowering a count is the only way to lose history without a click on a snapshot, and it is confirmed.
- Pruning is slower on a busy USB disk; it runs inside the run's lease, so the disk does not sleep during it.
