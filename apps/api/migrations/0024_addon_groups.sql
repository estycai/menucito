CREATE TABLE `addon_groups` (
	`id` text PRIMARY KEY NOT NULL,
	`restaurant_id` text NOT NULL,
	`title` text NOT NULL,
	`required` integer DEFAULT false NOT NULL,
	`min_qty` integer DEFAULT 0 NOT NULL,
	`max_qty` integer DEFAULT 1 NOT NULL,
	`visible` integer DEFAULT true NOT NULL,
	`position` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `addon_groups_restaurant_title_unique` ON `addon_groups` (`restaurant_id`,lower("title"));--> statement-breakpoint
CREATE INDEX `addon_groups_restaurant_required_position_idx` ON `addon_groups` (`restaurant_id`,`required`,`position`);--> statement-breakpoint
CREATE TABLE `addons` (
	`id` text PRIMARY KEY NOT NULL,
	`group_id` text NOT NULL,
	`name` text NOT NULL,
	`price_cents` integer NOT NULL,
	`cost_cents` integer,
	`max_qty` integer DEFAULT 1 NOT NULL,
	`visible` integer DEFAULT true NOT NULL,
	`available` integer DEFAULT true NOT NULL,
	`position` integer NOT NULL,
	FOREIGN KEY (`group_id`) REFERENCES `addon_groups`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `addons_group_position_idx` ON `addons` (`group_id`,`position`);--> statement-breakpoint
CREATE TABLE `product_addon_groups` (
	`product_id` text NOT NULL,
	`group_id` text NOT NULL,
	PRIMARY KEY(`product_id`, `group_id`),
	FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`group_id`) REFERENCES `addon_groups`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `product_addon_groups_group_idx` ON `product_addon_groups` (`group_id`);