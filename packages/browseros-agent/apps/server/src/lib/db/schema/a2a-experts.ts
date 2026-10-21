import type { A2AExpertRemote } from '@browseros/shared/schemas/a2a-agent'
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
} from 'drizzle-orm/sqlite-core'
import type { AgentCard, Task } from '../../../a2a/sdk/types'

export const a2aExperts = sqliteTable('a2a_experts', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  revision: text('revision').notNull(),
  remote: text('remote', { mode: 'json' }).$type<A2AExpertRemote>().notNull(),
  card: text('agent_card', { mode: 'json' }).$type<AgentCard>().notNull(),
  protocol: text('protocol', { mode: 'json' })
    .$type<{ binding: string; version: string }>()
    .notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  discoveredAt: integer('discovered_at').notNull(),
})
export const a2aExpertContexts = sqliteTable(
  'a2a_expert_contexts',
  {
    agentId: text('agent_id')
      .notNull()
      .references(() => a2aExperts.id, { onDelete: 'cascade' }),
    // Cloud/incognito conversations need not have a local conversations row.
    conversationId: text('conversation_id').notNull(),
    revision: text('revision').notNull(),
    contextId: text('context_id').notNull(),
  },
  (table) => [primaryKey({ columns: [table.agentId, table.conversationId] })],
)
export const a2aExpertTasks = sqliteTable(
  'a2a_expert_tasks',
  {
    agentId: text('agent_id')
      .notNull()
      .references(() => a2aExperts.id, { onDelete: 'cascade' }),
    conversationId: text('conversation_id').notNull(),
    taskId: text('task_id').notNull(),
    revision: text('revision').notNull(),
    task: text('task', { mode: 'json' }).$type<Task>().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.agentId, table.conversationId, table.taskId],
    }),
    index('a2a_expert_tasks_conversation_idx').on(table.conversationId),
  ],
)
