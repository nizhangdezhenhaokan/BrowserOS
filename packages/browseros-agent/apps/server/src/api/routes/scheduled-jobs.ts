/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import {
  isCalendarSchedule,
  isScheduleDay,
  isScheduleTime,
  MAX_REPEAT_INTERVAL_MINUTES,
  MAX_SCHEDULE_RETRIES,
  SCHEDULE_TYPES,
} from '@browseros/shared/schedules'
import { AutomationSessionIdSchema } from '@browseros/shared/skill-mentions'
import { zValidator } from '@hono/zod-validator'
import { Hono } from 'hono'
import { z } from 'zod'
import {
  dbScheduledJobStore,
  type ScheduledJobStore,
} from '../../lib/schedules/schedule-store'
import {
  type ScheduleSync,
  scheduleSync,
} from '../../lib/schedules/schedule-sync'
import type { Env } from '../types'

const IdParamSchema = z.object({ jobId: z.string().min(1) })

/**
 * Timestamps arrive as epoch numbers. The extension holds ISO strings today,
 * so the conversion belongs on its side of this boundary, keeping the database
 * consistent with the other tables here.
 */
const JobSchema = z.object({
  profileId: z.string().nullish(),
  name: z.string().min(1),
  query: z.string(),
  // Optional so older clients can update a job without clearing its skills.
  skillIds: z
    .array(z.string().trim().min(1))
    .transform((ids) => [...new Set(ids)])
    .optional(),
  skillMentions: z
    .array(
      z.object({
        skillId: z.string().min(1),
        name: z.string().trim().min(1),
        start: z.number().int().nonnegative(),
        automationSessionId: AutomationSessionIdSchema.optional(),
      }),
    )
    .nullish(),
  scheduleType: z.enum(SCHEDULE_TYPES),
  scheduleTime: z.string().nullish(),
  scheduleInterval: z.number().nullish(),
  scheduleDay: z.number().int().min(0).max(31).nullish(),
  repeatInterval: z
    .number()
    .int()
    .min(1)
    .max(MAX_REPEAT_INTERVAL_MINUTES)
    .nullish(),
  maxRetries: z.number().int().min(1).max(MAX_SCHEDULE_RETRIES).nullish(),
  enabled: z.boolean().optional(),
  providerId: z.string().nullish(),
  lastRunAt: z.number().nullish(),
  createdAt: z.number().optional(),
})

function hasTaskContent(job: { query: string; skillIds?: string[] }) {
  return !!job.query.trim() || job.skillIds?.length === 1
}

const taskContentError = '请输入提示词，或选择一个技能直接执行'

function validateTrigger(job: z.infer<typeof JobSchema>, ctx: z.RefinementCtx) {
  const { scheduleType, scheduleDay, scheduleTime } = job
  if (isCalendarSchedule(scheduleType) && !isScheduleTime(scheduleTime)) {
    ctx.addIssue({
      code: 'custom',
      path: ['scheduleTime'],
      message: '请输入有效的执行时间',
    })
  }
  if (
    (scheduleType === 'weekly' || scheduleType === 'monthly') &&
    !isScheduleDay(scheduleType, scheduleDay)
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['scheduleDay'],
      message: '请选择有效的执行日期',
    })
  }
}

function validateSkillMentions(
  job: z.infer<typeof JobSchema>,
  ctx: z.RefinementCtx,
) {
  let end = 0
  for (const {
    skillId,
    name,
    start,
    automationSessionId,
  } of job.skillMentions ?? []) {
    if (
      start < end ||
      (!automationSessionId && !job.skillIds?.includes(skillId)) ||
      !job.query.startsWith(name, start)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['skillMentions'],
        message: '技能或自动化任务标签必须对应提示词正文中的引用',
      })
      return
    }
    end = start + name.length
  }
}

const UpsertJobSchema = JobSchema.refine(hasTaskContent, taskContentError)
  .superRefine(validateTrigger)
  .superRefine(validateSkillMentions)

/** Bulk one-time import. Insert-if-absent, for the reason on the provider route. */
const ImportJobsSchema = z.object({
  jobs: z.array(
    JobSchema.extend({ id: z.string().min(1) })
      .refine(hasTaskContent, taskContentError)
      .superRefine(validateTrigger)
      .superRefine(validateSkillMentions),
  ),
})

export function createScheduledJobRoutes(
  options: { store?: ScheduledJobStore; sync?: ScheduleSync } = {},
) {
  const store = options.store ?? dbScheduledJobStore
  const sync = options.sync ?? scheduleSync

  return new Hono<Env>()
    .get('/', async (c) =>
      c.json({
        jobs: await store.list(),
        supportsScheduleTriggers: true,
        supportsScheduleRetries: true,
        supportsScheduledSkillMentions: true,
        supportsScheduledAutomationTasks: true,
      }),
    )
    .get(
      '/events',
      (c) =>
        new Response(sync.subscribe(c.req.raw.signal), {
          headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
          },
        }),
    )
    .post(
      '/sync/:requestId',
      zValidator('param', z.object({ requestId: z.string().uuid() })),
      zValidator(
        'json',
        z.object({ success: z.boolean(), error: z.string().optional() }),
      ),
      (c) => {
        const accepted = sync.acknowledge(
          c.req.valid('param').requestId,
          c.req.valid('json'),
        )
        return c.json({ accepted })
      },
    )
    .post('/import', zValidator('json', ImportJobsSchema), async (c) => {
      const imported: string[] = []
      const skipped: string[] = []
      for (const job of c.req.valid('json').jobs) {
        const saved = await store.insertIfAbsent(job)
        ;(saved ? imported : skipped).push(job.id)
      }
      if (imported.length > 0) sync.notify()
      return c.json({ imported, skipped })
    })
    .get('/:jobId', zValidator('param', IdParamSchema), async (c) => {
      const job = await store.get(c.req.valid('param').jobId)
      if (!job) return c.json({ error: 'Unknown scheduled job' }, 404)
      return c.json({ job })
    })
    .put(
      '/:jobId',
      zValidator('param', IdParamSchema),
      zValidator('json', UpsertJobSchema),
      async (c) => {
        const job = await store.upsert({
          ...c.req.valid('json'),
          id: c.req.valid('param').jobId,
        })
        sync.notify()
        return c.json({ job })
      },
    )
    .delete('/:jobId', zValidator('param', IdParamSchema), async (c) => {
      const deleted = await store.remove(c.req.valid('param').jobId)
      if (!deleted) return c.json({ error: 'Unknown scheduled job' }, 404)
      sync.notify()
      return c.json({ success: true })
    })
}
