# sanoid

How sanoid creates and prunes snapshots, how its retention policy is configured, and what it would take for an app to own that policy compared with pruning by itself. Facts and trade-offs only.

Sources: [sanoid README](https://github.com/jimsalterjrs/sanoid/blob/master/README.md), [sanoid.defaults.conf](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid.defaults.conf), [sanoid.conf](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid.conf), [sanoid script](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid). Read at `master` and release v2.3.0 (June 2025); older releases differ where noted. The host's installed version is unknown (see open questions).

## What it does

- `sanoid` is a Perl script that reads a policy, takes snapshots when they are due and destroys snapshots that fall outside the retention policy. It calls `zfs` for both ([sanoid script](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid)).
- It keeps no database of snapshots: each run decides from the existing snapshot names and creation times. It does keep a cache of the snapshot list (see Cache below).
- `sanoid --cron` takes snapshots, then prunes. Other options: `--take-snapshots`, `--prune-snapshots`, `--configdir`, `--cache-dir`, `--run-dir`, `--cache-ttl`, `--force-update`, `--readonly`, `--quiet`, `--verbose`, `--debug`, `--monitor-snapshots`, `--monitor-health`, `--monitor-capacity` ([README, Sanoid Command Line Options](https://github.com/jimsalterjrs/sanoid/blob/master/README.md)).
- Snapshots of one run are atomic per dataset, not across datasets: two datasets' snapshots may be a few transactions apart ([README, `--take-snapshots`](https://github.com/jimsalterjrs/sanoid/blob/master/README.md)).
- It is meant to run from cron every minute, or from a systemd timer; the Debian packaging's `sanoid.timer` runs every 15 minutes (`OnCalendar=*:0/15`) ([README](https://github.com/jimsalterjrs/sanoid/blob/master/README.md), [sanoid.timer](https://github.com/jimsalterjrs/sanoid/blob/master/packages/debian/sanoid.timer)). nas-sync only calls it on demand, so snapshots then happen only when a run or the menu asks.

## Configuration

- Two files: `sanoid.conf` (local policy) and `sanoid.defaults.conf` (shipped, "not user-editable"), both in `/etc/sanoid/` by default. `--configdir` changes where `sanoid.conf` is read from ([README](https://github.com/jimsalterjrs/sanoid/blob/master/README.md)).
- The README calls the format TOML; the script parses it as INI with `Config::IniFiles`. A section `[pool/dataset]` names a dataset; a section `[template_name]` defines a template; `use_template = name` applies it ([sanoid.conf example](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid.conf)).
- `sanoid.defaults.conf` is also the list of allowed keys: a key it does not define in `sanoid.conf` stops the run with a fatal error ([sanoid script, `init`](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid)).
- Keys that matter ([sanoid.defaults.conf](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid.defaults.conf)):

| Key                                                                                   | Meaning                                                                                      |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `frequently`, `hourly`, `daily`, `weekly`, `monthly`, `yearly`                        | Retention per kind. Defaults: 0, 48, 90, 0, 6, 0. `0` takes none and prunes existing ones.   |
| `frequent_period`                                                                     | Minutes per `frequently` snapshot (default 15).                                              |
| `hourly_min`, `daily_hour`, `daily_min`, `weekly_wday`, `monthly_mday`, …             | Preferred time of day for each kind (daily defaults to 23:59).                               |
| `autosnap`                                                                            | Take snapshots for this section (default on).                                                |
| `autoprune`                                                                           | Destroy snapshots beyond the policy (default on).                                            |
| `prune_defer`                                                                         | Prune only when the pool's used capacity is above this percentage (default 0: always prune). |
| `recursive`                                                                           | `yes` handles each descendant separately; `zfs` uses one atomic `zfs snapshot -r`.           |
| `process_children_only`, `skip_children`                                              | Apply to children only, or skip them.                                                        |
| `pre_snapshot_script`, `post_snapshot_script`, `pre_pruning_script`, `pruning_script` | Hooks run by sanoid (as root); `script_timeout` defaults to 5 seconds.                       |
| `hourly_warn`, `hourly_crit`, `daily_warn`, … (monitor keys)                          | Thresholds for `--monitor-snapshots`.                                                        |

- Sanoid works on every section in the config, not on one pool. There is no option to restrict a run to one dataset on the command line; the only scoping is the config (or a separate `--configdir`) ([README, options](https://github.com/jimsalterjrs/sanoid/blob/master/README.md)).
- A section whose dataset does not exist (a USB pool that is not imported): the snapshot listing `zfs get -Hrpt snapshot creation <datasets>` fails, and sanoid retries it for every dataset on the host. Taking a snapshot of the missing dataset fails with a `CRITICAL ERROR` warning and the run goes on ([sanoid script, `getsnaps`, `take_snapshots`](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid)).

## Naming and time

- Snapshot name: `autosnap_YYYY-MM-DD_HH:MM:SS_<kind>`, where kind is `frequently`, `hourly`, `daily`, `weekly`, `monthly` or `yearly` ([sanoid script, `take_snapshots`](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid)). The config has no key for the name.
- The timestamp uses the process's local time. The README recommends `TZ=UTC` "to prevent problems with daylight saving times", as nas-sync does ([README](https://github.com/jimsalterjrs/sanoid/blob/master/README.md)).
- One run can create several snapshots for one dataset when several kinds are due; each gets its own name.
- Sanoid only reads snapshots whose name starts with `autosnap` and ends in one of the kinds. Other snapshots are never pruned by it and do not count when it decides whether a new snapshot is due ([sanoid script, `getsnaps`](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid)).

## Pruning

- A snapshot of a kind is destroyed only when both hold: it is older than count × period (for `daily = 90`, 90 days), and there are more than `count` snapshots of that kind. Each destroy is a separate `zfs destroy` ([sanoid.defaults.conf](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid.defaults.conf), [sanoid script, `prune_snapshots`](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid)).
- Sanoid does not check holds or clones. A destroy that fails prints `could not remove <snap>` and pruning goes on ([sanoid script, `prune_snapshots`](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid)).
- Releases up to v2.2.0 defer pruning of a dataset while a `zfs send` or `zfs receive` references it, unless `--force-prune` is given. v2.3.0 deprecates `--force-prune` and no longer defers ([v2.2.0 script](https://github.com/jimsalterjrs/sanoid/blob/v2.2.0/sanoid), [v2.3.0 script](https://github.com/jimsalterjrs/sanoid/blob/v2.3.0/sanoid)).
- A dataset with `autoprune = no` is never pruned by sanoid, even if it has more snapshots than its counts. Replication targets use `autosnap = no` with `autoprune = yes` (`template_backup` in the [sanoid.conf example](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid.conf)).
- Lowering a count, or setting it to `0`, destroys the older snapshots of that kind on the next run without asking. That is irreversible.
- A lock file in `--run-dir` (`sanoid_pruning`) keeps two sanoid processes from pruning at once ([sanoid script, `checklock`](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid)).

## Cache

- Sanoid caches the snapshot list in `--cache-dir` (default `/var/cache/sanoid`) for 20 minutes (`--cache-ttl`); `--force-update` clears it ([README](https://github.com/jimsalterjrs/sanoid/blob/master/README.md), [sanoid script, `getsnaps`](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid)).
- Sanoid updates the cache after its own snapshots and prunes. Snapshots created or destroyed by another tool stay unseen by sanoid until the cache expires or a run uses `--force-update`.

## Can an app own the policy?

Facts:

- The policy is a text file read by a root-run Perl process. An app can own it by writing `sanoid.conf` (or its own file in a directory passed with `--configdir`) from its database. Sanoid has no API, only the file.
- The file has no per-snapshot metadata. The app cannot attach a reason or a keep-forever flag to one snapshot through sanoid; a hold makes sanoid's destroy fail without stopping the run ([zfs-hold](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-hold.8.html)).
- The file lives on the NAS host, not on the USB disk. The policy does not travel with a disk.
- A shared `sanoid.conf` also serves other datasets on the host. An app that rewrites it must keep other sections intact, or use a separate `--configdir` that lists only USB pools, which then needs its own timer or call.
- Sanoid reads the config once at the start of a run. Its lock files only coordinate sanoid processes, so a writer that replaces the file needs an atomic write (temporary file, then rename) so a run never reads half a file.
- A key sanoid does not know stops the whole run, so a generated config needs to match the installed version's `sanoid.defaults.conf`.

Trade-offs (not a recommendation):

| Option                                      | Gains                                                                                              | Costs                                                                                        |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Keep sanoid, policy edited outside the app  | Nothing to build; matches nas-sync.                                                                | The app cannot show or change retention; sanoid errors are invisible (nas-sync gap).         |
| App writes sanoid config, still runs sanoid | Proven prune logic; counts editable in UI.                                                         | Config-file generation; shared file risk; needs root to write `/etc`; version-specific keys. |
| App creates and prunes with `zfs` itself    | One source of truth; per-disk policy storable in the app or in pool user properties; exact errors. | The app must implement kinds, ages, holds and time zones; bugs destroy data.                 |
| App creates with `zfs`, sanoid prunes only  | Custom names and metadata.                                                                         | Sanoid ignores names without `autosnap_`, so it would not prune them.                        |

- Pool user properties (`zfs set notlost:retention=… pool`) would let a policy travel with the disk, but sanoid does not read them ([zfsprops, User Properties](https://openzfs.github.io/openzfs-docs/man/master/7/zfsprops.7.html)).
- Pruning by the app needs the same safety as manual destroy: dry run with `zfs destroy -nv`, hold check, never `-R`, only snapshots with the app's own name pattern ([zfs-destroy](https://openzfs.github.io/openzfs-docs/man/master/8/zfs-destroy.8.html)).

## Failure visibility

- After `--cron`, `--take-snapshots` or `--prune-snapshots`, sanoid exits 0 even when a `zfs snapshot` or `zfs destroy` failed: those failures are warnings on stderr. Only fatal problems (bad config, lock errors) end it with a non-zero code ([sanoid script, main and `take_snapshots`](https://github.com/jimsalterjrs/sanoid/blob/master/sanoid)). Confirming what happened needs stderr and a fresh `zfs list`.
- `--monitor-snapshots` is "designed to be run by a Nagios monitoring system" and compares snapshot ages with the `*_warn` and `*_crit` keys ([README](https://github.com/jimsalterjrs/sanoid/blob/master/README.md)).
