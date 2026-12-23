import { describe, expect, it } from 'bun:test'
import { createScheduledJobRoutes } from '../../../src/api/routes/scheduled-jobs'
import type { ScheduledJobRow } from '../../../src/lib/db/schema'
import type {
  ScheduledJobStore,
  ScheduledJobUpsert,
} from '../../../src/lib/schedules/schedule-store'

const JOB_ID = 'job-1'

function row(overrides: Partial<ScheduledJobRow> = {}): ScheduledJobRow {
  return {
    id: JOB_ID,
    profileId: null,
    name: 'Morning digest',
    query: 'summarise my inbox',
    skillIds: [],
    skillMentions: null,
    scheduleType: 'daily',
    scheduleTime: '09:00',
    scheduleInterval: null,
    scheduleDay: null,
    repeatInterval: null,
    maxRetries: null,
    enabled: true,
    providerId: 'provider-1',
    lastRunAt: null,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

function memoryStore(initial: ScheduledJobRow[] = []) {
  const rows = new Map(initial.map((r) => [r.id, r]))
  const store: ScheduledJobStore = {
    list: async () => [...rows.values()],
    get: async (id) => rows.get(id) ?? null,
    upsert: async (input: ScheduledJobUpsert) => {
      const existing = rows.get(input.id)
      const saved = {
        ...row(),
        ...existing,
        ...input,
        createdAt: existing?.createdAt ?? input.createdAt ?? 100,
        updatedAt: 200,
      } as ScheduledJobRow
      rows.set(saved.id, saved)
      return saved
    },
    insertIfAbsent: async (input: ScheduledJobUpsert) => {
      if (rows.has(input.id)) return null
      return store.upsert(input)
    },
    remove: async (id) => rows.delete(id),
  }
  return { store, rows }
}

const body = {
  name: 'Morning digest',
  query: 'summarise my inbox',
  scheduleType: 'daily' as const,
  scheduleTime: '09:00',
  providerId: 'provider-1',
}

function put(
  routes: ReturnType<typeof createScheduledJobRoutes>,
  payload: unknown,
) {
  return routes.request(`/${JOB_ID}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

describe('scheduled job routes', () => {
  it('lists jobs', async () => {
    const routes = createScheduledJobRoutes(memoryStore([row()]))
    const response = await routes.request('/')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      jobs: [{ id: JOB_ID, name: 'Morning digest' }],
      supportsScheduleRetries: true,
    })
  })

  it('saves a recorded automation reference without a library skill', async () => {
    const routes = createScheduledJobRoutes(memoryStore())
    const task = {
      skillId: '32db7548-b731-4b62-b376-3494d08d5013',
      name: '账单查询',
      start: 2,
      automationSessionId: 'recorded-session',
    }
    const payload = {
      ...body,
      query: '执行账单查询',
      skillIds: [],
      skillMentions: [task],
    }
    expect((await put(routes, payload)).status).toBe(200)
    const saved = await routes.request(`/${JOB_ID}`)
    expect((await saved.json()).job.skillMentions).toEqual([task])
    expect(
      (await put(routes, { ...payload, query: '无对应引用' })).status,
    ).toBe(400)
  })

  it('persists the retry limit when an older client edits the job', async () => {
    const routes = createScheduledJobRoutes(memoryStore())
    expect((await put(routes, { ...body, maxRetries: 2 })).status).toBe(200)
    expect((await put(routes, { ...body, name: 'Updated' })).status).toBe(200)
    const response = await routes.request(`/${JOB_ID}`)
    expect(await response.json()).toMatchObject({
      job: { name: 'Updated', maxRetries: 2 },
    })
  })

  it.each([0, 4, 1.5])('rejects invalid retry limit %s', async (maxRetries) => {
    const routes = createScheduledJobRoutes(memoryStore())
    expect((await put(routes, { ...body, maxRetries })).status).toBe(400)
  })

  it('returns 404 for an unknown job', async () => {
    const routes = createScheduledJobRoutes(memoryStore())
    expect((await routes.request(`/${JOB_ID}`)).status).toBe(404)
  })

  it('creates a job under the id from the path', async () => {
    const { store, rows } = memoryStore()
    const response = await put(createScheduledJobRoutes({ store }), body)
    expect(response.status).toBe(200)
    expect(rows.get(JOB_ID)?.query).toBe('summarise my inbox')
  })

  it('is idempotent: putting the same id twice keeps one row', async () => {
    const { store, rows } = memoryStore()
    const routes = createScheduledJobRoutes({ store })
    await put(routes, body)
    await put(routes, body)
    expect(rows.size).toBe(1)
  })

  // The job keeps pointing at the provider it was created against, which is
  // the reference the migration has to preserve when both move together.
  it('preserves the provider reference', async () => {
    const { store, rows } = memoryStore()
    await put(createScheduledJobRoutes({ store }), body)
    expect(rows.get(JOB_ID)?.providerId).toBe('provider-1')
  })

  it('accepts a job with no provider attached', async () => {
    const { store, rows } = memoryStore()
    const response = await put(createScheduledJobRoutes({ store }), {
      ...body,
      providerId: null,
    })
    expect(response.status).toBe(200)
    expect(rows.get(JOB_ID)?.providerId).toBeNull()
  })

  it('saves, deduplicates and clears selected skills', async () => {
    const { store, rows } = memoryStore()
    const routes = createScheduledJobRoutes({ store })
    const response = await put(routes, {
      ...body,
      skillIds: ['finance', 'summary', 'finance'],
    })
    expect(response.status).toBe(200)
    expect((await response.json()).job.skillIds).toEqual(['finance', 'summary'])
    expect((await (await routes.request('/')).json()).jobs[0].skillIds).toEqual(
      ['finance', 'summary'],
    )
    await put(routes, { ...body, skillIds: [] })
    expect(rows.get(JOB_ID)?.skillIds).toEqual([])
  })

  it('preserves skills when an older client omits them', async () => {
    const { store, rows } = memoryStore([row({ skillIds: ['finance'] })])
    await put(createScheduledJobRoutes({ store }), { ...body, lastRunAt: 123 })
    expect(rows.get(JOB_ID)?.skillIds).toEqual(['finance'])
  })

  it('stores the visible prompt together with its inline skill position', async () => {
    const routes = createScheduledJobRoutes(memoryStore())
    const payload = {
      ...body,
      query: '使用 caiwu-rag 完成',
      skillIds: ['finance'],
      skillMentions: [{ skillId: 'finance', name: 'caiwu-rag', start: 3 }],
    }
    expect((await put(routes, payload)).status).toBe(200)
    const response = await routes.request(`/${JOB_ID}`)
    expect(await response.json()).toMatchObject({ job: payload })
    expect((await put(routes, { ...payload, query: '完成' })).status).toBe(400)
    expect((await put(routes, { ...payload, skillIds: [] })).status).toBe(400)
  })

  it('saves and updates a single-skill job without a prompt', async () => {
    const { store, rows } = memoryStore()
    const routes = createScheduledJobRoutes({ store })
    const job = { ...body, query: '', skillIds: ['finance'] }
    expect((await put(routes, job)).status).toBe(200)
    expect(rows.get(JOB_ID)).toMatchObject({ query: '', skillIds: ['finance'] })
    expect((await put(routes, { ...job, enabled: false })).status).toBe(200)
    expect((await put(routes, { ...job, skillIds: [] })).status).toBe(400)
    expect(
      (await put(routes, { ...job, skillIds: ['finance', 'summary'] })).status,
    ).toBe(400)
  })

  it.each([{ skillIds: [''] }, { skillIds: [null] }, { skillIds: 'finance' }])(
    'rejects invalid skill IDs: %j',
    async ({ skillIds }) => {
      const routes = createScheduledJobRoutes(memoryStore())
      expect((await put(routes, { ...body, skillIds })).status).toBe(400)
    },
  )

  it('rejects an unknown schedule type', async () => {
    const routes = createScheduledJobRoutes(memoryStore())
    const response = await put(routes, { ...body, scheduleType: 'yearly' })
    expect(response.status).toBe(400)
  })

  it('stores and clears calendar and repeat fields and accepts startup without a time', async () => {
    const { store, rows } = memoryStore()
    const routes = createScheduledJobRoutes({ store })
    expect(
      (
        await put(routes, {
          ...body,
          scheduleType: 'weekly',
          scheduleDay: 0,
          repeatInterval: 30,
        })
      ).status,
    ).toBe(200)
    expect(rows.get(JOB_ID)).toMatchObject({
      scheduleType: 'weekly',
      scheduleDay: 0,
      repeatInterval: 30,
    })
    expect(
      (
        await put(routes, {
          ...body,
          scheduleType: 'monthly',
          scheduleDay: 31,
          repeatInterval: null,
        })
      ).status,
    ).toBe(200)
    expect(rows.get(JOB_ID)).toMatchObject({
      scheduleType: 'monthly',
      scheduleDay: 31,
      repeatInterval: null,
    })
    expect(
      (
        await put(routes, {
          ...body,
          scheduleType: 'startup',
          scheduleTime: null,
          scheduleDay: null,
        })
      ).status,
    ).toBe(200)
    expect(rows.get(JOB_ID)).toMatchObject({
      scheduleType: 'startup',
      scheduleTime: null,
      scheduleDay: null,
    })
  })

  it.each([
    { scheduleType: 'weekly', scheduleDay: 7 },
    { scheduleType: 'weekly', scheduleDay: 1, scheduleTime: null },
    { scheduleType: 'monthly', scheduleDay: 0 },
    { scheduleType: 'daily', repeatInterval: 1441 },
  ])('rejects invalid trigger settings: %j', async (settings) => {
    expect(
      (
        await put(createScheduledJobRoutes(memoryStore()), {
          ...body,
          ...settings,
        })
      ).status,
    ).toBe(400)
  })

  it('rejects a body missing the query', async () => {
    const routes = createScheduledJobRoutes(memoryStore())
    const response = await put(routes, { name: 'no query' })
    expect(response.status).toBe(400)
  })

  it('deletes a job', async () => {
    const { store, rows } = memoryStore([row()])
    const routes = createScheduledJobRoutes({ store })
    expect(
      (await routes.request(`/${JOB_ID}`, { method: 'DELETE' })).status,
    ).toBe(200)
    expect(rows.size).toBe(0)
  })

  it('returns 404 deleting an unknown job', async () => {
    const routes = createScheduledJobRoutes(memoryStore())
    expect(
      (await routes.request(`/${JOB_ID}`, { method: 'DELETE' })).status,
    ).toBe(404)
  })

  describe('import', () => {
    async function importJobs(
      routes: ReturnType<typeof createScheduledJobRoutes>,
      jobs: unknown[],
    ) {
      return routes.request('/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jobs }),
      })
    }

    it('inserts a job that is not there yet', async () => {
      const { store, rows } = memoryStore()
      const routes = createScheduledJobRoutes({ store })
      const response = await importJobs(routes, [{ ...body, id: JOB_ID }])

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ imported: [JOB_ID], skipped: [] })
      expect(rows.get(JOB_ID)).toMatchObject({ name: 'Morning digest' })
    })

    it('leaves an existing job untouched and reports it skipped', async () => {
      const { store, rows } = memoryStore([row({ name: 'Edited since' })])
      const routes = createScheduledJobRoutes({ store })
      const response = await importJobs(routes, [
        { ...body, id: JOB_ID, name: 'Stale copy' },
      ])

      expect(await response.json()).toEqual({ imported: [], skipped: [JOB_ID] })
      expect(rows.get(JOB_ID)?.name).toBe('Edited since')
    })

    it('rejects a job with no id', async () => {
      const routes = createScheduledJobRoutes(memoryStore())
      expect((await importJobs(routes, [body])).status).toBe(400)
    })
  })
})
