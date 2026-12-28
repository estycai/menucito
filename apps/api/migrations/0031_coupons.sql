DROP TABLE `promo_codes`;--> statement-breakpoint
CREATE TABLE `promo_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`code` text NOT NULL,
	`kind` text NOT NULL,
	`value` integer NOT NULL,
	`cap_cents` integer,
	`scope` text DEFAULT 'all' NOT NULL,
	`audience` text DEFAULT 'everyone' NOT NULL,
	`all_locales` integer DEFAULT true NOT NULL,
	`min_order_cents` integer,
	`max_uses` integer,
	`max_uses_per_customer` integer DEFAULT 1,
	`starts_at` text,
	`ends_at` text,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `owner_accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `promo_codes_account_code_unique` ON `promo_codes` (`account_id`, lower(`code`));--> statement-breakpoint
CREATE INDEX `promo_codes_account_idx` ON `promo_codes` (`account_id`);--> statement-breakpoint
CREATE TABLE `promo_code_locales` (
	`promo_code_id` text NOT NULL,
	`restaurant_id` text NOT NULL,
	PRIMARY KEY(`promo_code_id`, `restaurant_id`),
	FOREIGN KEY (`promo_code_id`) REFERENCES `promo_codes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `promo_code_locales_restaurant_idx` ON `promo_code_locales` (`restaurant_id`);--> statement-breakpoint
CREATE TABLE `promo_code_targets` (
	`id` text PRIMARY KEY NOT NULL,
	`promo_code_id` text NOT NULL,
	`restaurant_id` text NOT NULL,
	`product_id` text,
	`category_id` text,
	FOREIGN KEY (`promo_code_id`) REFERENCES `promo_codes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `promo_code_targets_coupon_restaurant_idx` ON `promo_code_targets` (`promo_code_id`,`restaurant_id`);--> statement-breakpoint
CREATE INDEX `promo_code_targets_product_idx` ON `promo_code_targets` (`product_id`);--> statement-breakpoint
CREATE INDEX `promo_code_targets_category_idx` ON `promo_code_targets` (`category_id`);--> statement-breakpoint
CREATE TABLE `promo_code_customers` (
	`promo_code_id` text NOT NULL,
	`phone` text NOT NULL,
	`extra_uses` integer DEFAULT 0 NOT NULL,
	`linked_at` integer NOT NULL,
	`linked_by_member_id` text,
	PRIMARY KEY(`promo_code_id`, `phone`),
	FOREIGN KEY (`promo_code_id`) REFERENCES `promo_codes`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`linked_by_member_id`) REFERENCES `restaurant_members`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `promo_code_customers_phone_idx` ON `promo_code_customers` (`phone`);--> statement-breakpoint
ALTER TABLE `orders` ADD `coupon_code` text;--> statement-breakpoint
CREATE INDEX `orders_promo_code_phone_idx` ON `orders` (`promo_code_id`,`customer_phone`);
