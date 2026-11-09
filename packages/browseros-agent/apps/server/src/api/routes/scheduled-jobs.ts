/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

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
const UpsertJobSchema = z.object({
  profileId: z.string().nullish(),
  name: z.string().min(1),
  query: z.string().min(1),
  // Optional so older clients can update a job without clearing its skills.
  skillIds: z
    .array(z.string().trim().min(1))
    .transform((ids) => [...new Set(ids)])
    .optional(),
  scheduleType: z.enum(['daily', 'hourly', 'minutes']),
  scheduleTime: z.string().nullish(),
  scheduleInterval: z.number().nullish(),
  enabled: z.boolean().optional(),
  providerId: z.string().nullish(),
  lastRunAt: z.number().nullish(),
  createdAt: z.number().optional(),
})

/** Bulk one-time import. Insert-if-absent, for the reason on the provider route. */
const ImportJobsSchema = z.object({
  jobs: z.array(UpsertJobSchema.extend({ id: z.string().min(1) })),
})

export function createScheduledJobRoutes(
  options: { store?: ScheduledJobStore; sync?: ScheduleSync } = {},
) {
  const store = options.store ?? dbScheduledJobStore
  const sync = options.sync ?? scheduleSync

  return new Hono<Env>()
    .get('/', async (c) => c.json({ jobs: await store.list() }))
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
