CREATE TABLE `owner_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_user_id` text NOT NULL,
	`plan` text DEFAULT 'basic' NOT NULL,
	`status` text DEFAULT 'trial' NOT NULL,
	`max_locales_override` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`owner_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX `owner_accounts_owner_user_id_unique` ON `owner_accounts` (`owner_user_id`);--> statement-breakpoint
-- Backfill: one owner account per existing restaurant (1:1 before this migration).
INSERT INTO `owner_accounts` (`id`, `owner_user_id`, `plan`, `status`, `max_locales_override`, `created_at`, `updated_at`)
SELECT
	lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-' || substr('89ab', abs(random()) % 4 + 1, 1) || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
	`owner_id`, `plan`, `status`, NULL, `created_at`, `updated_at`
FROM `restaurants`;--> statement-breakpoint
-- Alter `restaurants` in place so none of its 15+ child tables ever cascade-delete under D1's active FKs.
DROP INDEX `restaurants_owner_id_unique`;--> statement-breakpoint
ALTER TABLE `restaurants` ADD `account_id` text REFERENCES `owner_accounts`(`id`) ON DELETE cascade;--> statement-breakpoint
UPDATE `restaurants` SET `account_id` = (SELECT `id` FROM `owner_accounts` WHERE `owner_user_id` = `restaurants`.`owner_id`);--> statement-breakpoint
CREATE INDEX `restaurants_account_id_idx` ON `restaurants` (`account_id`);--> statement-breakpoint
ALTER TABLE `restaurants` DROP COLUMN `plan`;--> statement-breakpoint
ALTER TABLE `restaurants` DROP COLUMN `status`;--> statement-breakpoint
-- Back up every row referencing `roles` or `restaurant_members` so both tables can be rebuilt cleanly
-- with `PRAGMA foreign_keys = ON` (D1 runs migrations inside a transaction where `foreign_keys = OFF` is ignored).
CREATE TABLE `__bak_role_permissions` AS SELECT `role_id`, `permission` FROM `role_permissions`;--> statement-breakpoint
CREATE TABLE `__bak_restaurant_members` AS
SELECT `m`.`id`, `r`.`account_id`, `m`.`restaurant_id`, `m`.`user_id`, `m`.`role_id`, `m`.`first_name`, `m`.`last_name`, `m`.`phone`, `m`.`is_owner`, `m`.`is_courier`, `m`.`active`, `m`.`created_at`, `m`.`updated_at`
FROM `restaurant_members` AS `m`
INNER JOIN `restaurants` AS `r` ON `r`.`id` = `m`.`restaurant_id`;--> statement-breakpoint
CREATE TABLE `__bak_orders_courier` AS SELECT `id`, `courier_member_id` FROM `orders` WHERE `courier_member_id` IS NOT NULL;--> statement-breakpoint
CREATE TABLE `__bak_orders_settled` AS SELECT `id`, `settled_by_member_id` FROM `orders` WHERE `settled_by_member_id` IS NOT NULL;--> statement-breakpoint
CREATE TABLE `__bak_cash_sessions_members` AS SELECT `id`, `opened_by_member_id`, `closed_by_member_id` FROM `cash_sessions` WHERE `opened_by_member_id` IS NOT NULL OR `closed_by_member_id` IS NOT NULL;--> statement-breakpoint
CREATE TABLE `__bak_cash_movements_members` AS SELECT `id`, `courier_member_id`, `created_by_member_id` FROM `cash_movements` WHERE `courier_member_id` IS NOT NULL OR `created_by_member_id` IS NOT NULL;--> statement-breakpoint
-- Clear references before dropping `restaurant_members` and `roles`.
UPDATE `orders` SET `courier_member_id` = NULL WHERE `courier_member_id` IS NOT NULL;--> statement-breakpoint
UPDATE `orders` SET `settled_by_member_id` = NULL WHERE `settled_by_member_id` IS NOT NULL;--> statement-breakpoint
DELETE FROM `restaurant_members`;--> statement-breakpoint
DELETE FROM `role_permissions`;--> statement-breakpoint
-- Rebuild `roles` scoped by `account_id`.
CREATE TABLE `__new_roles` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`is_system` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `owner_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
INSERT INTO `__new_roles` (`id`, `account_id`, `name`, `is_system`, `active`, `created_at`, `updated_at`)
SELECT `ro`.`id`, `r`.`account_id`, `ro`.`name`, `ro`.`is_system`, `ro`.`active`, `ro`.`created_at`, `ro`.`updated_at`
FROM `roles` AS `ro`
INNER JOIN `restaurants` AS `r` ON `r`.`id` = `ro`.`restaurant_id`;--> statement-breakpoint
DROP TABLE `restaurant_members`;--> statement-breakpoint
DROP TABLE `roles`;--> statement-breakpoint
ALTER TABLE `__new_roles` RENAME TO `roles`;--> statement-breakpoint
CREATE UNIQUE INDEX `roles_account_name_unique` ON `roles` (`account_id`,lower("name"));--> statement-breakpoint
INSERT INTO `role_permissions` (`role_id`, `permission`) SELECT `role_id`, `permission` FROM `__bak_role_permissions`;--> statement-breakpoint
DROP TABLE `__bak_role_permissions`;--> statement-breakpoint
-- Recreate `restaurant_members` scoped by `account_id` with `all_locales`, preserving every member id.
CREATE TABLE `restaurant_members` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role_id` text NOT NULL,
	`first_name` text NOT NULL,
	`last_name` text NOT NULL,
	`phone` text,
	`is_owner` integer DEFAULT false NOT NULL,
	`is_courier` integer DEFAULT false NOT NULL,
	`all_locales` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `owner_accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`role_id`) REFERENCES `roles`(`id`) ON UPDATE no action ON DELETE no action
);--> statement-breakpoint
INSERT INTO `restaurant_members` (`id`, `account_id`, `user_id`, `role_id`, `first_name`, `last_name`, `phone`, `is_owner`, `is_courier`, `all_locales`, `active`, `created_at`, `updated_at`)
SELECT `id`, `account_id`, `user_id`, `role_id`, `first_name`, `last_name`, `phone`, `is_owner`, `is_courier`, CASE WHEN `is_owner` = 1 THEN 1 ELSE 0 END, `active`, `created_at`, `updated_at`
FROM `__bak_restaurant_members`;--> statement-breakpoint
CREATE UNIQUE INDEX `restaurant_members_user_id_unique` ON `restaurant_members` (`user_id`);--> statement-breakpoint
CREATE INDEX `restaurant_members_account_active_idx` ON `restaurant_members` (`account_id`,`active`);--> statement-breakpoint
-- Create `member_restaurants` and backfill one row per existing member.
CREATE TABLE `member_restaurants` (
	`member_id` text NOT NULL,
	`restaurant_id` text NOT NULL,
	PRIMARY KEY(`member_id`, `restaurant_id`),
	FOREIGN KEY (`member_id`) REFERENCES `restaurant_members`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE INDEX `member_restaurants_restaurant_idx` ON `member_restaurants` (`restaurant_id`);--> statement-breakpoint
INSERT INTO `member_restaurants` (`member_id`, `restaurant_id`) SELECT `id`, `restaurant_id` FROM `__bak_restaurant_members`;--> statement-breakpoint
DROP TABLE `__bak_restaurant_members`;--> statement-breakpoint
-- Restore every member FK reference on orders, cash_sessions and cash_movements.
UPDATE `orders` SET `courier_member_id` = (SELECT `courier_member_id` FROM `__bak_orders_courier` WHERE `id` = `orders`.`id`) WHERE `id` IN (SELECT `id` FROM `__bak_orders_courier`);--> statement-breakpoint
UPDATE `orders` SET `settled_by_member_id` = (SELECT `settled_by_member_id` FROM `__bak_orders_settled` WHERE `id` = `orders`.`id`) WHERE `id` IN (SELECT `id` FROM `__bak_orders_settled`);--> statement-breakpoint
UPDATE `cash_sessions` SET `opened_by_member_id` = (SELECT `opened_by_member_id` FROM `__bak_cash_sessions_members` WHERE `id` = `cash_sessions`.`id`), `closed_by_member_id` = (SELECT `closed_by_member_id` FROM `__bak_cash_sessions_members` WHERE `id` = `cash_sessions`.`id`) WHERE `id` IN (SELECT `id` FROM `__bak_cash_sessions_members`);--> statement-breakpoint
UPDATE `cash_movements` SET `courier_member_id` = (SELECT `courier_member_id` FROM `__bak_cash_movements_members` WHERE `id` = `cash_movements`.`id`), `created_by_member_id` = (SELECT `created_by_member_id` FROM `__bak_cash_movements_members` WHERE `id` = `cash_movements`.`id`) WHERE `id` IN (SELECT `id` FROM `__bak_cash_movements_members`);--> statement-breakpoint
DROP TABLE `__bak_orders_courier`;--> statement-breakpoint
DROP TABLE `__bak_orders_settled`;--> statement-breakpoint
DROP TABLE `__bak_cash_sessions_members`;--> statement-breakpoint
DROP TABLE `__bak_cash_movements_members`;
