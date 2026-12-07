CREATE TABLE `dataset_retention` (
	`disk_id` text NOT NULL,
	`dataset_path` text NOT NULL,
	`days` integer NOT NULL,
	`weeks` integer NOT NULL,
	`months` integer NOT NULL,
	`years` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`disk_id`, `dataset_path`),
	FOREIGN KEY (`disk_id`) REFERENCES `disks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `disks` ADD `retention_years` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `sync_runs` ADD `snapshot_dataset` text;