PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_sync_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text,
	`job_name` text NOT NULL,
	`pool_id` text,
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
	FOREIGN KEY (`pool_id`) REFERENCES `pools`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
INSERT INTO `__new_sync_runs`("id", "job_id", "job_name", "pool_id", "pool_name", "disk_label", "trigger", "dry_run", "keep_awake", "scheduled_for", "status", "step", "steps", "queued_at", "started_at", "ended_at", "settings", "helper_handle", "helper_seq", "mount_id", "copy_seq_base", "files_copied", "bytes_copied", "files_deleted", "exit_code", "error_code", "error_message", "warning_code", "warning_message", "snapshot_name", "snapshot_dataset", "progress_bytes", "progress_percent", "progress_rate", "progress_files", "progress_deleted", "current_file", "log_seq", "log_trimmed", "log_removed_at", "seen_at") SELECT "id", "job_id", "job_name", "pool_id", "pool_name", "disk_label", "trigger", "dry_run", "keep_awake", "scheduled_for", "status", "step", "steps", "queued_at", "started_at", "ended_at", "settings", "helper_handle", "helper_seq", "mount_id", "copy_seq_base", "files_copied", "bytes_copied", "files_deleted", "exit_code", "error_code", "error_message", "warning_code", "warning_message", "snapshot_name", "snapshot_dataset", "progress_bytes", "progress_percent", "progress_rate", "progress_files", "progress_deleted", "current_file", "log_seq", "log_trimmed", "log_removed_at", "seen_at" FROM `sync_runs`;--> statement-breakpoint
DROP TABLE `sync_runs`;--> statement-breakpoint
ALTER TABLE `__new_sync_runs` RENAME TO `sync_runs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `sync_runs_pool_status_index` ON `sync_runs` (`pool_id`,`status`,`queued_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_job_index` ON `sync_runs` (`job_id`,`queued_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_queued_at_index` ON `sync_runs` (`queued_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_seen_at_index` ON `sync_runs` (`seen_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `sync_runs_job_scheduled_for_index` ON `sync_runs` (`job_id`,`scheduled_for`) WHERE "sync_runs"."scheduled_for" IS NOT NULL;