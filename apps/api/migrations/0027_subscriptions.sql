CREATE TABLE `subscription_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`subscription_id` text NOT NULL,
	`mp_payment_id` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`status` text NOT NULL,
	`paid_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`subscription_id`) REFERENCES `subscriptions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subscription_payments_mp_payment_id_unique` ON `subscription_payments` (`mp_payment_id`);--> statement-breakpoint
CREATE INDEX `subscription_payments_subscription_idx` ON `subscription_payments` (`subscription_id`);--> statement-breakpoint
CREATE TABLE `subscriptions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`mp_preapproval_id` text NOT NULL,
	`plan` text NOT NULL,
	`cycle` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`status` text NOT NULL,
	`paid_until` integer,
	`cancel_requested_at` integer,
	`last_payment_rejected_at` integer,
	`expiry_notice_sent_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `owner_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `subscriptions_mp_preapproval_id_unique` ON `subscriptions` (`mp_preapproval_id`);--> statement-breakpoint
CREATE INDEX `subscriptions_account_idx` ON `subscriptions` (`account_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `subscriptions_account_open_unique` ON `subscriptions` (`account_id`) WHERE "subscriptions"."status" IN ('pending', 'authorized', 'paused');--> statement-breakpoint
ALTER TABLE `owner_accounts` DROP COLUMN `status`;