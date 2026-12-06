# 0007: Moving nas-sync config over

A one-time management command imports `nas-sync` config: disks, jobs, encrypted passwords and the schedules that fit the picker.

## Context

`nas-sync` keeps disks and tasks with plaintext passwords in `config.json`, and its crontab is the only record of schedules (see [research](../research/nas-sync.md)). The management command is in [platform 0005](../../platform/decisions/0005-management-command.md).

## Options weighed

- Import config and convert crontab lines; import config only; no import.

## Decision

- `notlost migrate-nas-sync <config.json>`, the subcommand listed in [platform 0005](../../platform/decisions/0005-management-command.md), creates disks and jobs from the file. SMB passwords are encrypted into the secret store ([platform 0002](../../platform/decisions/0002-secrets-and-audit-log.md)).
- It also reads the crontab lines tagged `# nas-sync-device:<id>` and gives each job of that disk a schedule when the cron expression fits the picker. Whatever does not fit, and the old per-disk snapshot flag, is listed in a report and set up by hand.
- A disk is created from its configured bus id and fingerprint; if the disk is attached, it is recognised as in [devices 0001](../../devices/decisions/0001-adding-and-recognising-disks.md). The old `rsync_options` string is not carried over: [0004](0004-rsync-options-and-deletion.md) applies, every job gets mirror on as nas-sync always deleted, and options outside the fixed base are listed in the report.
- The command changes nothing in the crontab or the old config.

## Consequences

- Plaintext passwords can be deleted from the old config afterwards.
- The user removes the `nas-sync` crontab lines by hand; until then both tools may run the same copy.
- Anything the import cannot map is reported, never guessed.
