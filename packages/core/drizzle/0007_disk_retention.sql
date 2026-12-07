ALTER TABLE `disks` ADD `retention_days` integer DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE `disks` ADD `retention_weeks` integer DEFAULT 4 NOT NULL;--> statement-breakpoint
ALTER TABLE `disks` ADD `retention_months` integer DEFAULT 6 NOT NULL;