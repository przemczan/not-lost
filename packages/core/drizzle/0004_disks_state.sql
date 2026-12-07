ALTER TABLE `disks` ADD `usb_model` text;--> statement-breakpoint
ALTER TABLE `disks` ADD `size_bytes` integer;--> statement-breakpoint
ALTER TABLE `disks` ADD `sleep_when_idle` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `disks` ADD `last_woken_at` text;--> statement-breakpoint
ALTER TABLE `disks` ADD `problem_code` text;--> statement-breakpoint
ALTER TABLE `disks` ADD `problem_message` text;--> statement-breakpoint
ALTER TABLE `disks` ADD `problem_at` text;--> statement-breakpoint
ALTER TABLE `disks` ADD `pool_size_bytes` integer;--> statement-breakpoint
ALTER TABLE `disks` ADD `pool_allocated_bytes` integer;--> statement-breakpoint
ALTER TABLE `disks` ADD `space_at` text;--> statement-breakpoint
CREATE UNIQUE INDEX `disks_pool_guid_index` ON `disks` (`pool_guid`);--> statement-breakpoint
CREATE UNIQUE INDEX `disks_fingerprint_index` ON `disks` (`usb_vendor`,`usb_product`,`usb_serial`) WHERE "disks"."usb_serial" <> '';--> statement-breakpoint
CREATE UNIQUE INDEX `disks_label_index` ON `disks` (lower("label"));