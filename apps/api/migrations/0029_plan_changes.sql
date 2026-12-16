CREATE TABLE `plan_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`subscription_id` text NOT NULL,
	`to_plan` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`mp_preference_id` text,
	`init_point` text,
	`mp_payment_id` text,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `owner_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`subscription_id`) REFERENCES `subscriptions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `plan_changes_account_idx` ON `plan_changes` (`account_id`);--> statement-breakpoint
CREATE INDEX `plan_changes_status_idx` ON `plan_changes` (`status`);--> statement-breakpoint
ALTER TABLE `subscriptions` ADD `next_plan` text;