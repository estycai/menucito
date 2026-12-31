CREATE TABLE `notification_reads` (
	`restaurant_id` text NOT NULL,
	`user_id` text NOT NULL,
	`last_opened_at` integer NOT NULL,
	PRIMARY KEY(`restaurant_id`, `user_id`),
	FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`restaurant_id` text NOT NULL,
	`type` text NOT NULL,
	`order_id` text,
	`created_at` integer NOT NULL,
	`resolved_at` integer,
	FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`order_id`) REFERENCES `orders`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_open_order_unique` ON `notifications` (`order_id`,`type`) WHERE "notifications"."resolved_at" is null and "notifications"."order_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_open_local_unique` ON `notifications` (`restaurant_id`,`type`) WHERE "notifications"."resolved_at" is null and "notifications"."order_id" is null;--> statement-breakpoint
CREATE INDEX `notifications_restaurant_created_idx` ON `notifications` (`restaurant_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `notifications_created_idx` ON `notifications` (`created_at`);--> statement-breakpoint
CREATE INDEX `notifications_order_idx` ON `notifications` (`order_id`);--> statement-breakpoint
ALTER TABLE `order_notifications` ADD `opened_at` integer;