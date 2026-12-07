CREATE TABLE `disks` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`usb_vendor` text NOT NULL,
	`usb_product` text NOT NULL,
	`usb_serial` text NOT NULL,
	`usb_port` text NOT NULL,
	`pool_name` text,
	`pool_guid` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `smb_shares` (
	`id` text PRIMARY KEY NOT NULL,
	`address` text NOT NULL,
	`username` text NOT NULL,
	`encrypted_password` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
