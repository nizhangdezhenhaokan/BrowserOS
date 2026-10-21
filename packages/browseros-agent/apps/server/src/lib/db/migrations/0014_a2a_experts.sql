CREATE TABLE `a2a_expert_contexts` (
	`agent_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`revision` text NOT NULL,
	`context_id` text NOT NULL,
	PRIMARY KEY(`agent_id`, `conversation_id`),
	FOREIGN KEY (`agent_id`) REFERENCES `a2a_experts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `a2a_expert_tasks` (
	`agent_id` text NOT NULL,
	`conversation_id` text NOT NULL,
	`task_id` text NOT NULL,
	`revision` text NOT NULL,
	`task` text NOT NULL,
	PRIMARY KEY(`agent_id`, `conversation_id`, `task_id`),
	FOREIGN KEY (`agent_id`) REFERENCES `a2a_experts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `a2a_expert_tasks_conversation_idx` ON `a2a_expert_tasks` (`conversation_id`);--> statement-breakpoint
CREATE TABLE `a2a_experts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`revision` text NOT NULL,
	`remote` text NOT NULL,
	`agent_card` text NOT NULL,
	`protocol` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`discovered_at` integer NOT NULL
);
