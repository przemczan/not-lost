CREATE TABLE `disk_health` (
	`disk_id` text PRIMARY KEY NOT NULL,
	`report` text,
	`unavailable_reason` text,
	`read_at` text NOT NULL,
	FOREIGN KEY (`disk_id`) REFERENCES `disks`(`id`) ON UPDATE no action ON DELETE cascade
);
