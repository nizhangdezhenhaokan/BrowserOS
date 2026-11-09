PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_scheduled_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`profile_id` text,
	`name` text NOT NULL,
	`query` text NOT NULL,
	`skill_ids` text DEFAULT '[]' NOT NULL,
	`schedule_type` text NOT NULL,
	`schedule_time` text,
	`schedule_interval` integer,
	`enabled` integer DEFAULT true NOT NULL,
	`provider_id` text,
	`last_run_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
INSERT INTO `__new_scheduled_jobs`("id", "profile_id", "name", "query", "skill_ids", "schedule_type", "schedule_time", "schedule_interval", "enabled", "provider_id", "last_run_at", "created_at", "updated_at") SELECT "id", "profile_id", "name", "query", "skill_ids", "schedule_type", "schedule_time", "schedule_interval", "enabled", "provider_id", "last_run_at", "created_at", "updated_at" FROM `scheduled_jobs`;--> statement-breakpoint
DROP TABLE `scheduled_jobs`;--> statement-breakpoint
ALTER TABLE `__new_scheduled_jobs` RENAME TO `scheduled_jobs`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `scheduled_jobs_profile_id_idx` ON `scheduled_jobs` (`profile_id`);--> statement-breakpoint
CREATE INDEX `scheduled_jobs_enabled_idx` ON `scheduled_jobs` (`enabled`);