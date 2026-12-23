import { describe, expect, it } from 'bun:test'
import type { ToolExecutionOptions } from 'ai'
import { buildScheduleToolSet } from '../../src/agent/schedule-tools'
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
        skillIds: [],
        skillMentions: null,
        profileId: null,
        scheduleTime: null,
        scheduleInterval: null,
        scheduleDay: null,
        repeatInterval: null,
        maxRetries: null,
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

async function execute<Input>(
  tool: { execute?: (input: Input, options: ToolExecutionOptions) => unknown },
  args: Input,
) {
  const result = (await tool.execute?.(args, {
    toolCallId: 'call-1',
    messages: [],
    context: {},
  })) as {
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

describe('schedule synchronization', () => {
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
})

describe('schedule management from chat', () => {
  it('only exposes listing and cancellation', () => {
    expect(Object.keys(buildScheduleToolSet()).sort()).toEqual([
      'cancel_schedule',
      'list_schedules',
    ])
  })

  it('lists IDs and waits for alarm removal before confirming cancellation', async () => {
    const store = memoryStore()
    const synced = Promise.withResolvers<void>()
    const tools = buildScheduleToolSet({
      store,
      sync: {
        request: async () => synced.promise,
        notify: () => {},
      },
    })
    const job = await store.upsert({
      id: 'job-1',
      name: '会计处取数',
      query: '执行会计处取数',
      scheduleType: 'daily',
      scheduleTime: '09:00',
    })
    expect((await execute(tools.list_schedules, {})).data.jobs).toMatchObject([
      { jobId: job.id, enabled: true },
    ])
    let finished = false
    const pending = execute(tools.cancel_schedule, { jobId: job.id }).then(
      (result) => {
        finished = true
        return result
      },
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect((await store.get(job.id))?.enabled).toBe(false)
    expect(finished).toBe(false)
    synced.resolve()
    expect((await pending).data).toMatchObject({
      type: 'schedule_cancelled',
      jobId: job.id,
      enabled: false,
    })
    expect(await store.list()).toHaveLength(1)
    expect(
      (await execute(tools.cancel_schedule, { jobId: job.id })).data.type,
    ).toBe('schedule_cancelled')
  })

  it('keeps a task disabled after a sync failure and permits retry', async () => {
    const store = memoryStore()
    let fail = true
    const tools = buildScheduleToolSet({
      store,
      sync: {
        request: async () => {
          if (fail) throw new Error('worker offline')
        },
        notify: () => {},
      },
    })
    const created = await store.upsert({
      id: 'job-1',
      name: '取数',
      query: '取数',
      scheduleType: 'daily',
    })
    await expect(
      execute(tools.cancel_schedule, { jobId: created.id }),
    ).rejects.toThrow('尚未确认清除闹钟')
    expect((await store.get(created.id))?.enabled).toBe(false)
    fail = false
    expect(
      (await execute(tools.cancel_schedule, { jobId: created.id })).data.type,
    ).toBe('schedule_cancelled')
    await expect(
      execute(tools.cancel_schedule, { jobId: 'unknown' }),
    ).rejects.toThrow('未找到')
  })
})
