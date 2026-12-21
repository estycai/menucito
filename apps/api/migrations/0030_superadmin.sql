CREATE TABLE `manual_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`plan` text NOT NULL,
	`extra_locales` integer DEFAULT 0 NOT NULL,
	`period_start` integer NOT NULL,
	`paid_until` integer NOT NULL,
	`method` text NOT NULL,
	`amount_cents` integer,
	`note` text,
	`created_by_email` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `owner_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `manual_payments_account_idx` ON `manual_payments` (`account_id`);--> statement-breakpoint
CREATE TABLE `superadmin_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`at` integer NOT NULL,
	`origin` text NOT NULL,
	`actor_email` text NOT NULL,
	`account_id` text NOT NULL,
	`restaurant_id` text,
	`support_session_id` text,
	`action` text NOT NULL,
	`label` text NOT NULL,
	`detail` text,
	`result` text NOT NULL,
	`status` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `superadmin_audit_account_at_idx` ON `superadmin_audit` (`account_id`,`at`);--> statement-breakpoint
CREATE INDEX `superadmin_audit_at_idx` ON `superadmin_audit` (`at`);--> statement-breakpoint
CREATE TABLE `support_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`restaurant_id` text NOT NULL,
	`actor_email` text NOT NULL,
	`grant_token_hash` text NOT NULL,
	`grant_expires_at` integer NOT NULL,
	`session_id` text,
	`expires_at` integer,
	`revoked_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `owner_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `session`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `support_sessions_grant_token_hash_unique` ON `support_sessions` (`grant_token_hash`);--> statement-breakpoint
CREATE INDEX `support_sessions_account_idx` ON `support_sessions` (`account_id`);--> statement-breakpoint
CREATE INDEX `support_sessions_session_idx` ON `support_sessions` (`session_id`);--> statement-breakpoint
ALTER TABLE `owner_accounts` ADD `manual_paid_until` integer;--> statement-breakpoint
ALTER TABLE `restaurant_members` ADD `is_support` integer DEFAULT false NOT NULL;