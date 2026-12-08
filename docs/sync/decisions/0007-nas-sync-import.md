# 0007: Moving nas-sync config over

A one-time management command imports `nas-sync` config: disks, jobs, encrypted passwords and the schedules that fit the picker.

> Superseded in part by [0008](0008-jobs-on-a-pool.md): each imported device becomes a disk with one pool, and its jobs land on that pool.

## Context

`nas-sync` keeps disks and tasks with plaintext passwords in `config.json`, and its crontab is the only record of schedules (see [research](../research/nas-sync.md)). The management command is in [platform 0005](../../platform/decisions/0005-management-command.md).

## Options weighed

- Import config and convert crontab lines; import config only; no import.

## Decision

- `notlost migrate-nas-sync <config.json>`, the subcommand listed in [platform 0005](../../platform/decisions/0005-management-command.md), creates disks and jobs from the file. SMB passwords are encrypted into the secret store ([platform 0002](../../platform/decisions/0002-secrets-and-audit-log.md)).
- It also reads the crontab lines tagged `# nas-sync-device:<id>` and gives each job of that disk a schedule when the cron expression fits the picker. Whatever does not fit, and the old per-disk snapshot flag, is listed in a report and set up by hand.
- A disk is imported only when it is attached. It is matched by its fingerprint (`vendor:product:serial`, nas-sync's `identity`) or, when the config has none, by its bus id. Its pool must have the configured name: Add disk is asked to expect it, so a different pool is refused as a pool mismatch ([devices 0001](../../devices/decisions/0001-adding-and-recognising-disks.md)). A disk found asleep is woken once by the normal addition, as Add disk does. A disk that is not attached is reported with its tasks, and a re-run imports it once it is.
- The old `rsync_options` string is not carried over: [0004](0004-rsync-options-and-deletion.md) applies, every job gets mirror on as nas-sync always deleted, and no excludes. The letters `-a` stands for (`rlptgoD`) are covered; any other option, such as `-z` or `--bwlimit`, is reported. A config without `rsync_options` is taken as nas-sync's default, `artzh`, so `-z` and `-h` are reported.
- A task's source `//host/share/rest` becomes the address `//host/share` and the subfolder `rest`; a source that is not that form is not imported. Its destination is made relative to the pool's root mountpoint (`/<pool>` when the pool is not imported); one outside it is not imported and reported.
- Disabled tasks are imported disabled.
- Crontab lines are read when they end in the tag `# nas-sync-device:<id>`. A line becomes a schedule only in the forms of [sync 0002](0002-schedules.md): daily `M H * * *`, weekly `M H * * <days>` (a list or range of weekdays, 0 and 7 both Sunday, three-letter names), monthly `M H D * *` with D from 1 to 28. M and H are single integers. A range that wraps through Sunday, such as `fri-sun`, is not converted. A disk with more than one tagged line gets no schedule on any job. Lines for an unknown device, or without a tag, are reported. The old per-disk `--snapshot` flag is reported.
- The command runs as a one-shot of the server's code as the service user ([platform 0005](../../platform/decisions/0005-management-command.md)). Root reads `config.json` and the tagged crontab lines (root's own crontab, or a file given with `--crontab`) and sends them on stdin: the config's bytes, a newline, a `#notlost-crontab` line, then one tagged line per line. Passwords never travel in an argument, the environment or a file, and are encrypted through the helper's `secrets.encrypt` ([platform 0002](../../platform/decisions/0002-secrets-and-audit-log.md)). The input, config and crontab lines together, is capped at 1 MiB: the root side refuses more before it stops the service, and the one-shot refuses more on its own.
- A config that does not parse is refused with the field path, such as `sync_tasks.0.password: should be a string`, never its value. The import then stops with nothing imported, as it does when the key or the helper is missing.
- A re-run adds nothing twice. A job with the same name, disk and destination counts as already imported. A disk already in NotLost is reused when its pool has the configured name, and is reported when it is unclear which disk it is or its pool differs.
- The database is backed up first (a normal backup, `notlost-<timestamp>.sqlite`), and the web service is stopped meanwhile and started again if it was running.
- The crontab and the old config are never changed. There is no dry run: the backup is the way back.
- The report has four sections: Imported (disks and jobs, with schedule), Not imported (with the reason), To set up by hand, and Next steps.

## Consequences

- Plaintext passwords can be deleted from the old config afterwards.
- The user removes the `nas-sync` crontab lines by hand; until then both tools may run the same copy.
- Anything the import cannot map is reported, never guessed.
