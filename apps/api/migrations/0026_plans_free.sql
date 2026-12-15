-- Spec 25: three plans (free / basic / pro). Hand-written on purpose: drizzle wants to rebuild
-- owner_accounts to change the column default, and dropping it would cascade-delete every locale.
-- The SQL default of `plan` stays 'basic'; every insert sets `plan` explicitly ('free').
ALTER TABLE `owner_accounts` ADD `extra_locales` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `owner_accounts` SET `plan` = 'free' WHERE `plan` = 'basic';--> statement-breakpoint
ALTER TABLE `restaurant_members` ADD `plan_paused_at` integer;
