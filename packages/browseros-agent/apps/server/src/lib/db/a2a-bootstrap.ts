// Kept in sync with 0014_a2a_experts.sql for packaged builds without migrations.
export const a2aExpertSchemaStatements: string[] = [
  'CREATE TABLE IF NOT EXISTS `a2a_expert_contexts` (\n\t`agent_id` text NOT NULL,\n\t`conversation_id` text NOT NULL,\n\t`revision` text NOT NULL,\n\t`context_id` text NOT NULL,\n\tPRIMARY KEY(`agent_id`, `conversation_id`),\n\tFOREIGN KEY (`agent_id`) REFERENCES `a2a_experts`(`id`) ON UPDATE no action ON DELETE cascade\n);',
  'CREATE TABLE IF NOT EXISTS `a2a_expert_tasks` (\n\t`agent_id` text NOT NULL,\n\t`conversation_id` text NOT NULL,\n\t`task_id` text NOT NULL,\n\t`revision` text NOT NULL,\n\t`task` text NOT NULL,\n\tPRIMARY KEY(`agent_id`, `conversation_id`, `task_id`),\n\tFOREIGN KEY (`agent_id`) REFERENCES `a2a_experts`(`id`) ON UPDATE no action ON DELETE cascade\n);',
  'CREATE INDEX IF NOT EXISTS `a2a_expert_tasks_conversation_idx` ON `a2a_expert_tasks` (`conversation_id`);',
  'CREATE TABLE IF NOT EXISTS `a2a_experts` (\n\t`id` text PRIMARY KEY NOT NULL,\n\t`name` text NOT NULL,\n\t`enabled` integer DEFAULT true NOT NULL,\n\t`revision` text NOT NULL,\n\t`remote` text NOT NULL,\n\t`agent_card` text NOT NULL,\n\t`protocol` text NOT NULL,\n\t`created_at` integer NOT NULL,\n\t`updated_at` integer NOT NULL,\n\t`discovered_at` integer NOT NULL\n);',
]
