-- Every disk added through devices 0001 has a pool name and GUID; stop before changing anything if one doesn't
-- (devices 0006). The backup taken before the migration restores the old state.
CREATE TEMP TABLE `migration_0011_guard` (`failed` integer NOT NULL);--> statement-breakpoint
CREATE TEMP TRIGGER `migration_0011_guard_check` BEFORE INSERT ON `migration_0011_guard` WHEN NEW.`failed`
BEGIN
	SELECT RAISE(ABORT, 'Migration 0011 stopped: a stored disk has no pool name or pool GUID.');
END;
--> statement-breakpoint
INSERT INTO `migration_0011_guard` SELECT EXISTS (SELECT 1 FROM `disks` WHERE `pool_name` IS NULL OR `pool_name` = '' OR `pool_guid` IS NULL OR `pool_guid` = '');--> statement-breakpoint
DROP TABLE `migration_0011_guard`;--> statement-breakpoint
CREATE TABLE `pool_members` (
	`pool_id` text NOT NULL,
	`disk_id` text,
	`vdev_guid` text,
	`partition_uuid` text,
	`whole_disk` integer,
	`missing_since` text,
	FOREIGN KEY (`pool_id`) REFERENCES `pools`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`disk_id`) REFERENCES `disks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pool_members_vdev_index` ON `pool_members` (`pool_id`,`vdev_guid`);--> statement-breakpoint
CREATE UNIQUE INDEX `pool_members_disk_index` ON `pool_members` (`pool_id`,`disk_id`);--> statement-breakpoint
CREATE INDEX `pool_members_disk_id_index` ON `pool_members` (`disk_id`);--> statement-breakpoint
CREATE TABLE `pools` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`guid` text NOT NULL,
	`layout` text NOT NULL,
	`size_bytes` integer,
	`allocated_bytes` integer,
	`space_at` text,
	`retention_days` integer DEFAULT 7 NOT NULL,
	`retention_weeks` integer DEFAULT 4 NOT NULL,
	`retention_months` integer DEFAULT 6 NOT NULL,
	`retention_years` integer DEFAULT 0 NOT NULL,
	`problem_code` text,
	`problem_message` text,
	`problem_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pools_guid_unique` ON `pools` (`guid`);--> statement-breakpoint
-- Each disk gets one Single Pool with a new id (a random v4 UUID) and one member pointing at it, whose vdev GUID,
-- Partition and whole-disk flag the first wake fills (devices 0006). The pool problems move to the Pool; every
-- other code, `failed` included, stays on the Disk.
INSERT INTO `pools`("id", "name", "guid", "layout", "size_bytes", "allocated_bytes", "space_at", "retention_days", "retention_weeks", "retention_months", "retention_years", "problem_code", "problem_message", "problem_at", "created_at", "updated_at")
SELECT
	lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-'
		|| substr('89ab', 1 + abs(random()) % 4, 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
	"pool_name", "pool_guid", 'single', "pool_size_bytes", "pool_allocated_bytes", "space_at",
	"retention_days", "retention_weeks", "retention_months", "retention_years",
	CASE WHEN "problem_code" IN ('pool-in-use-elsewhere', 'export-failed', 'locked') THEN "problem_code" END,
	CASE WHEN "problem_code" IN ('pool-in-use-elsewhere', 'export-failed', 'locked') THEN "problem_message" END,
	CASE WHEN "problem_code" IN ('pool-in-use-elsewhere', 'export-failed', 'locked') THEN "problem_at" END,
	"created_at", "updated_at"
FROM `disks`;--> statement-breakpoint
INSERT INTO `pool_members`("pool_id", "disk_id") SELECT `pools`."id", `disks`."id" FROM `disks` JOIN `pools` ON `pools`."guid" = `disks`."pool_guid";--> statement-breakpoint
UPDATE `disks` SET "problem_code" = NULL, "problem_message" = NULL, "problem_at" = NULL WHERE "problem_code" IN ('pool-in-use-elsewhere', 'export-failed', 'locked');--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_dataset_retention` (
	`pool_id` text NOT NULL,
	`dataset_path` text NOT NULL,
	`days` integer NOT NULL,
	`weeks` integer NOT NULL,
	`months` integer NOT NULL,
	`years` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`pool_id`, `dataset_path`),
	FOREIGN KEY (`pool_id`) REFERENCES `pools`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_dataset_retention`("pool_id", "dataset_path", "days", "weeks", "months", "years", "created_at", "updated_at") SELECT `pool_members`."pool_id", "dataset_path", "days", "weeks", "months", "years", "created_at", "updated_at" FROM `dataset_retention` JOIN `pool_members` ON `pool_members`."disk_id" = `dataset_retention`."disk_id";--> statement-breakpoint
DROP TABLE `dataset_retention`;--> statement-breakpoint
ALTER TABLE `__new_dataset_retention` RENAME TO `dataset_retention`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE TABLE `__new_sync_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`share_id` text NOT NULL,
	`source_subpath` text NOT NULL,
	`pool_id` text NOT NULL,
	`destination_path` text NOT NULL,
	`mirror` integer DEFAULT true NOT NULL,
	`excludes` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`schedule` text,
	`schedule_set_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`share_id`) REFERENCES `smb_shares`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`pool_id`) REFERENCES `pools`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_sync_jobs`("id", "name", "share_id", "source_subpath", "pool_id", "destination_path", "mirror", "excludes", "enabled", "schedule", "schedule_set_at", "created_at", "updated_at") SELECT "id", "name", "share_id", "source_subpath", `pool_members`."pool_id", "destination_path", "mirror", "excludes", "enabled", "schedule", "schedule_set_at", "created_at", "updated_at" FROM `sync_jobs` JOIN `pool_members` ON `pool_members`."disk_id" = `sync_jobs`."disk_id";--> statement-breakpoint
DROP TABLE `sync_jobs`;--> statement-breakpoint
ALTER TABLE `__new_sync_jobs` RENAME TO `sync_jobs`;--> statement-breakpoint
CREATE UNIQUE INDEX `sync_jobs_share_id_unique` ON `sync_jobs` (`share_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `sync_jobs_name_index` ON `sync_jobs` (lower("name"));--> statement-breakpoint
CREATE INDEX `sync_jobs_pool_index` ON `sync_jobs` (`pool_id`);--> statement-breakpoint
CREATE TABLE `__new_sync_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text,
	`job_name` text NOT NULL,
	`pool_id` text NOT NULL,
	`pool_name` text NOT NULL,
	`disk_label` text NOT NULL,
	`trigger` text NOT NULL,
	`dry_run` integer DEFAULT false NOT NULL,
	`keep_awake` integer DEFAULT false NOT NULL,
	`scheduled_for` text,
	`status` text NOT NULL,
	`step` text,
	`steps` text DEFAULT '[]' NOT NULL,
	`queued_at` text NOT NULL,
	`started_at` text,
	`ended_at` text,
	`settings` text,
	`helper_handle` text,
	`helper_seq` integer DEFAULT 0 NOT NULL,
	`mount_id` text,
	`copy_seq_base` integer,
	`files_copied` integer,
	`bytes_copied` integer,
	`files_deleted` integer,
	`exit_code` integer,
	`error_code` text,
	`error_message` text,
	`warning_code` text,
	`warning_message` text,
	`snapshot_name` text,
	`snapshot_dataset` text,
	`progress_bytes` integer,
	`progress_percent` real,
	`progress_rate` integer,
	`progress_files` integer,
	`progress_deleted` integer,
	`current_file` text,
	`log_seq` integer DEFAULT 0 NOT NULL,
	`log_trimmed` integer DEFAULT 0 NOT NULL,
	`log_removed_at` text,
	`seen_at` text,
	FOREIGN KEY (`job_id`) REFERENCES `sync_jobs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`pool_id`) REFERENCES `pools`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_sync_runs`("id", "job_id", "job_name", "pool_id", "pool_name", "disk_label", "trigger", "dry_run", "keep_awake", "scheduled_for", "status", "step", "steps", "queued_at", "started_at", "ended_at", "settings", "helper_handle", "helper_seq", "mount_id", "copy_seq_base", "files_copied", "bytes_copied", "files_deleted", "exit_code", "error_code", "error_message", "warning_code", "warning_message", "snapshot_name", "snapshot_dataset", "progress_bytes", "progress_percent", "progress_rate", "progress_files", "progress_deleted", "current_file", "log_seq", "log_trimmed", "log_removed_at", "seen_at") SELECT `sync_runs`."id", "job_id", "job_name", `pools`."id", `pools`."name", "disk_label", "trigger", "dry_run", "keep_awake", "scheduled_for", "status", "step", "steps", "queued_at", "started_at", "ended_at", "settings", "helper_handle", "helper_seq", "mount_id", "copy_seq_base", "files_copied", "bytes_copied", "files_deleted", "exit_code", "error_code", "error_message", "warning_code", "warning_message", "snapshot_name", "snapshot_dataset", "progress_bytes", "progress_percent", "progress_rate", "progress_files", "progress_deleted", "current_file", "log_seq", "log_trimmed", "log_removed_at", "seen_at" FROM `sync_runs` JOIN `pool_members` ON `pool_members`."disk_id" = `sync_runs`."disk_id" JOIN `pools` ON `pools`."id" = `pool_members`."pool_id" ORDER BY `sync_runs`.rowid;--> statement-breakpoint
DROP TABLE `sync_runs`;--> statement-breakpoint
ALTER TABLE `__new_sync_runs` RENAME TO `sync_runs`;--> statement-breakpoint
CREATE INDEX `sync_runs_pool_status_index` ON `sync_runs` (`pool_id`,`status`,`queued_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_job_index` ON `sync_runs` (`job_id`,`queued_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_queued_at_index` ON `sync_runs` (`queued_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_seen_at_index` ON `sync_runs` (`seen_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `sync_runs_job_scheduled_for_index` ON `sync_runs` (`job_id`,`scheduled_for`) WHERE "sync_runs"."scheduled_for" IS NOT NULL;--> statement-breakpoint
DROP INDEX `disks_pool_guid_index`;--> statement-breakpoint
ALTER TABLE `disks` DROP COLUMN `pool_name`;--> statement-breakpoint
ALTER TABLE `disks` DROP COLUMN `pool_guid`;--> statement-breakpoint
ALTER TABLE `disks` DROP COLUMN `pool_size_bytes`;--> statement-breakpoint
ALTER TABLE `disks` DROP COLUMN `pool_allocated_bytes`;--> statement-breakpoint
ALTER TABLE `disks` DROP COLUMN `space_at`;--> statement-breakpoint
ALTER TABLE `disks` DROP COLUMN `retention_days`;--> statement-breakpoint
ALTER TABLE `disks` DROP COLUMN `retention_weeks`;--> statement-breakpoint
ALTER TABLE `disks` DROP COLUMN `retention_months`;--> statement-breakpoint
ALTER TABLE `disks` DROP COLUMN `retention_years`;--> statement-breakpoint
ALTER TABLE `audit_entries` ADD `pool_id` text;--> statement-breakpoint
ALTER TABLE `audit_entries` ADD `pool_name` text;--> statement-breakpoint
CREATE INDEX `audit_entries_pool_at_index` ON `audit_entries` (`pool_id`,`at`);