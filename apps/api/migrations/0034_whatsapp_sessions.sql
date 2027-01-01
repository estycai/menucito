CREATE TABLE `whatsapp_sessions` (
	`restaurant_id` text PRIMARY KEY NOT NULL,
	`server_id` text NOT NULL,
	`phone` text,
	`status` text NOT NULL,
	`status_detail` text,
	`auto_send` integer DEFAULT true NOT NULL,
	`connected_at` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`restaurant_id`) REFERENCES `restaurants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `whatsapp_sessions_connected_phone_unique` ON `whatsapp_sessions` (`phone`) WHERE "whatsapp_sessions"."status" = 'connected';--> statement-breakpoint
CREATE INDEX `whatsapp_sessions_server_idx` ON `whatsapp_sessions` (`server_id`);