CREATE TABLE `admin` (
	`id` integer PRIMARY KEY NOT NULL,
	`password_hash` text,
	`password_changed_at` text,
	`failed_sign_ins` integer DEFAULT 0 NOT NULL,
	`paused_until` text,
	CONSTRAINT "admin_single_row" CHECK("admin"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `audit_entries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`who` text NOT NULL,
	`action` text NOT NULL,
	`disk_id` text,
	`disk_name` text,
	`result` text NOT NULL,
	`detail` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_entries_at_index` ON `audit_entries` (`at`);--> statement-breakpoint
CREATE INDEX `audit_entries_disk_at_index` ON `audit_entries` (`disk_id`,`at`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` text NOT NULL,
	`last_seen_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sessions_token_hash_unique` ON `sessions` (`token_hash`);