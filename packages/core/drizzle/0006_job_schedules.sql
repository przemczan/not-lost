ALTER TABLE `sync_jobs` ADD `schedule` text;--> statement-breakpoint
ALTER TABLE `sync_jobs` ADD `schedule_set_at` text;--> statement-breakpoint
CREATE UNIQUE INDEX `sync_runs_job_scheduled_for_index` ON `sync_runs` (`job_id`,`scheduled_for`) WHERE "sync_runs"."scheduled_for" IS NOT NULL;