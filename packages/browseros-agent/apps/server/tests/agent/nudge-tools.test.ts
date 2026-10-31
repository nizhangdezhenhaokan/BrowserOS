import { describe, expect, it } from 'bun:test'
import type { z } from 'zod'
import { buildNudgeToolSet } from '../../src/agent/nudge-tools'
import { createScheduledJobRoutes } from '../../src/api/routes/scheduled-jobs'
import type { ScheduledJobRow } from '../../src/lib/db/schema'
import type { ScheduledJobStore } from '../../src/lib/schedules/schedule-store'
import { ScheduleSync } from '../../src/lib/schedules/schedule-sync'

function memoryStore(): ScheduledJobStore {
  const rows = new Map<string, ScheduledJobRow>()
  const store: ScheduledJobStore = {
    list: async () => [...rows.values()],
    get: async (id) => rows.get(id) ?? null,
    upsert: async (input) => {
      const job: ScheduledJobRow = {
        profileId: null,
        scheduleTime: null,
        scheduleInterval: null,
        enabled: true,
        providerId: null,
        lastRunAt: null,
        ...input,
        createdAt: rows.get(input.id)?.createdAt ?? Date.now(),
        updatedAt: Date.now(),
      }
      rows.set(job.id, job)
      return job
    },
    insertIfAbsent: async (input) =>
      rows.has(input.id) ? null : store.upsert(input),
    remove: async (id) => rows.delete(id),
  }
  return store
}

const input = {
  query: '每天查看商品价格，降价时附上原价、现价和优惠链接。',
  suggestedName: '商品价格监控',
  scheduleType: 'daily' as const,
}

async function execute(
  tool: ReturnType<typeof buildNudgeToolSet>[string],
  args: Record<string, unknown> = input,
  toolCallId = 'call-1',
) {
  const result = (await tool.execute?.(args, { toolCallId, messages: [] })) as {
    isError: boolean
    content: { text: string }[]
  }
  return { ...result, data: JSON.parse(result.content[0].text) }
}

async function nextEvent(reader: ReadableStreamDefaultReader<Uint8Array>) {
  const { value } = await reader.read()
  return JSON.parse(
    new TextDecoder()
      .decode(value)
      .replace(/^data: /, '')
      .trim(),
  ) as { requestId: string | null }
}

describe('schedule creation from chat', () => {
  it('saves the enabled job before success and waits for the browser alarm receipt', async () => {
    const store = memoryStore()
    const sync = new ScheduleSync()
    const routes = createScheduledJobRoutes({ store, sync })
    const stream = await routes.request('/events')
    if (!stream.body) throw new Error('Missing events stream')
    const reader = stream.body.getReader()
    try {
      await nextEvent(reader)
      const tools = buildNudgeToolSet({
        conversationId: 'chat-1',
        providerId: 'qwen',
        store,
        sync,
      })
      let finished = false
      const pending = execute(tools.create_schedule).then((value) => {
        finished = true
        return value
      })
      const event = await nextEvent(reader)
      const list = (await (await routes.request('/')).json()) as {
        jobs: ScheduledJobRow[]
      }
      expect(list.jobs).toHaveLength(1)
      expect(list.jobs[0]).toMatchObject({
        name: '商品价格监控',
        query: input.query,
        enabled: true,
        scheduleType: 'daily',
        scheduleTime: '09:00',
        providerId: 'qwen',
      })
      expect(finished).toBe(false)
      const receipt = await routes.request(`/sync/${event.requestId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ success: true }),
      })
      expect(await receipt.json()).toEqual({ accepted: true })
      expect((await pending).data).toMatchObject({
        type: 'schedule_created',
        jobId: list.jobs[0].id,
        scheduleTime: '09:00',
      })
      // Replayed tool results preserve the saved id and later user edits.
      const edit = await routes.request(`/${list.jobs[0].id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...list.jobs[0],
          name: '用户修改的名称',
          scheduleTime: '10:30',
        }),
      })
      expect(edit.status).toBe(200)
      expect((await nextEvent(reader)).requestId).toBeNull()
      const replay = execute(tools.create_schedule)
      const replayEvent = await nextEvent(reader)
      sync.acknowledge(String(replayEvent.requestId), { success: true })
      expect((await replay).data).toMatchObject({
        jobId: list.jobs[0].id,
        suggestedName: '用户修改的名称',
        scheduleTime: '10:30',
      })
      expect(await store.list()).toHaveLength(1)
    } finally {
      await reader.cancel()
    }
  })

  it('rolls back and returns an error if registering the alarm fails', async () => {
    const store = memoryStore()
    const sync = new ScheduleSync()
    const reader = sync.subscribe().getReader()
    try {
      await nextEvent(reader)
      const tools = buildNudgeToolSet({ conversationId: 'chat', store, sync })
      const pending = execute(tools.create_schedule)
      const event = await nextEvent(reader)
      sync.acknowledge(String(event.requestId), {
        success: false,
        error: 'Alarm quota exceeded',
      })
      await expect(pending).rejects.toThrow('Alarm quota exceeded')
      expect(await store.list()).toEqual([])
      expect((await nextEvent(reader)).requestId).toBeNull()
    } finally {
      await reader.cancel()
    }
  })

  it('does not leave a phantom job when the extension is unavailable', async () => {
    const store = memoryStore()
    const sync = new ScheduleSync(30)
    const tools = buildNudgeToolSet({ conversationId: 'chat', store, sync })
    await expect(execute(tools.create_schedule)).rejects.toThrow('浏览器未确认')
    expect(await store.list()).toEqual([])
  })

  it('repairs a pending handoff after the extension reconnects', async () => {
    const sync = new ScheduleSync()
    const request = sync.request()
    const reader = sync.subscribe().getReader()
    try {
      await nextEvent(reader)
      const event = await nextEvent(reader)
      expect(sync.acknowledge(String(event.requestId), { success: true })).toBe(
        true,
      )
      await request
      expect(sync.acknowledge(String(event.requestId), { success: true })).toBe(
        false,
      )
    } finally {
      await reader.cancel()
    }
  })

  it('keeps unsolicited suggestions non-mutating and explicitly uncreated', async () => {
    const store = memoryStore()
    const tools = buildNudgeToolSet({ conversationId: 'chat', store })
    const output = await execute(tools.suggest_schedule)
    expect(output.data.type).toBe('schedule_suggestion')
    expect(output.data.message).toContain('尚未创建')
    expect(await store.list()).toEqual([])
  })

  it('stores interval schedules and rejects invalid times before execution', async () => {
    const store = memoryStore()
    const tools = buildNudgeToolSet({
      conversationId: 'chat',
      store,
      sync: { request: async () => {}, notify: () => {} },
    })
    const schema = tools.create_schedule.inputSchema as z.ZodType
    expect(schema.safeParse({ ...input, scheduleTime: '25:90' }).success).toBe(
      false,
    )
    expect(schema.safeParse({ ...input, scheduleInterval: 0 }).success).toBe(
      false,
    )
    expect(schema.safeParse({ ...input, query: ' ' }).success).toBe(false)
    const output = await execute(tools.create_schedule, {
      ...input,
      scheduleType: 'hourly',
      scheduleInterval: 2,
    })
    expect(output.data).toMatchObject({
      scheduleType: 'hourly',
      scheduleInterval: 2,
      scheduleTime: null,
    })
  })
})
