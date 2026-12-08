CREATE TABLE `pool_additions` (
	`id` text PRIMARY KEY NOT NULL,
	`disk_id` text NOT NULL,
	`step` text NOT NULL,
	`space` text NOT NULL,
	`pool_name` text NOT NULL,
	`exported_pools` text DEFAULT '[]' NOT NULL,
	`pool_id` text,
	`error_code` text,
	`error_message` text,
	`started_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`disk_id`) REFERENCES `disks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`pool_id`) REFERENCES `pools`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `pool_additions_disk_index` ON `pool_additions` (`disk_id`,`step`);