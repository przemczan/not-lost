CREATE TABLE `sync_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`share_id` text NOT NULL,
	`source_subpath` text NOT NULL,
	`disk_id` text NOT NULL,
	`destination_path` text NOT NULL,
	`mirror` integer DEFAULT true NOT NULL,
	`excludes` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`share_id`) REFERENCES `smb_shares`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`disk_id`) REFERENCES `disks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_jobs_share_id_unique` ON `sync_jobs` (`share_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `sync_jobs_name_index` ON `sync_jobs` (lower("name"));--> statement-breakpoint
CREATE INDEX `sync_jobs_disk_index` ON `sync_jobs` (`disk_id`);--> statement-breakpoint
CREATE TABLE `sync_run_log` (
	`run_id` text NOT NULL,
	`seq` integer NOT NULL,
	`at` text NOT NULL,
	`kind` text NOT NULL,
	`text` text NOT NULL,
	PRIMARY KEY(`run_id`, `seq`),
	FOREIGN KEY (`run_id`) REFERENCES `sync_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `sync_run_log_kind_index` ON `sync_run_log` (`run_id`,`kind`);--> statement-breakpoint
CREATE TABLE `sync_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`job_id` text,
	`job_name` text NOT NULL,
	`disk_id` text NOT NULL,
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
	FOREIGN KEY (`disk_id`) REFERENCES `disks`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sync_runs_disk_status_index` ON `sync_runs` (`disk_id`,`status`,`queued_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_job_index` ON `sync_runs` (`job_id`,`queued_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_queued_at_index` ON `sync_runs` (`queued_at`);--> statement-breakpoint
CREATE INDEX `sync_runs_seen_at_index` ON `sync_runs` (`seen_at`);