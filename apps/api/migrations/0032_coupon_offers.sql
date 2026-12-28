ALTER TABLE `promo_code_customers` ADD `whatsapp_opened_at` integer;--> statement-breakpoint
ALTER TABLE `promo_code_customers` ADD `whatsapp_opened_by_member_id` text REFERENCES restaurant_members(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `restaurant_settings` ADD `coupon_message` text;