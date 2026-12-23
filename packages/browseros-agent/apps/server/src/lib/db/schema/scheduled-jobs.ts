/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  SCHEDULE_TYPES,
  type ScheduledSkillMention,
} from '@browseros/shared/schedules'
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm'
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/**
 * Scheduled jobs, mirroring the shape the extension holds today.
 *
 * `providerId` is a runtime target ID: it can name a configured LLM, an ACP
 * agent, or the built-in model, which has no row in the providers table.
 *
 * Do not constrain it to providers: virtual IDs must remain selectable, and a
 * deleted provider must surface as unavailable rather than silently changing
 * the model the task runs on.
 *
 * Timestamps are epoch integers here while the extension holds ISO strings.
 * The database is internally consistent this way, and the route layer converts.
 */
export const scheduledJobs = sqliteTable(
  'scheduled_jobs',
  {
    id: text('id').primaryKey(),
    profileId: text('profile_id'),
    name: text('name').notNull(),
    query: text('query').notNull(),
    skillIds: text('skill_ids', { mode: 'json' })
      .$type<string[]>()
      .notNull()
      .default([]),
    skillMentions: text('skill_mentions', { mode: 'json' }).$type<
      ScheduledSkillMention[]
    >(),
    scheduleType: text('schedule_type', {
      enum: SCHEDULE_TYPES,
    }).notNull(),
    scheduleTime: text('schedule_time'),
    scheduleInterval: integer('schedule_interval'),
    scheduleDay: integer('schedule_day'),
    repeatInterval: integer('repeat_interval'),
    maxRetries: integer('max_retries'),
    enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
    providerId: text('provider_id'),
    lastRunAt: integer('last_run_at'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('scheduled_jobs_profile_id_idx').on(table.profileId),
    index('scheduled_jobs_enabled_idx').on(table.enabled),
  ],
)

export type ScheduledJobRow = InferSelectModel<typeof scheduledJobs>
export type NewScheduledJobRow = InferInsertModel<typeof scheduledJobs>
