import { describe, expect, it } from 'bun:test'
import { type ModelMessage, stepCountIs, ToolLoopAgent, tool } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { z } from 'zod'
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

const input = {
  query: '每天查看商品价格，降价时附上原价、现价和优惠链接。',
  suggestedName: '商品价格监控',
  scheduleType: 'daily' as const,
}

const testedMessages: ModelMessage[] = [
  { role: 'user', content: input.query },
  {
    role: 'assistant',
    content: [
      {
        type: 'tool-call',
        toolCallId: 'test-1',
        toolName: 'read',
        input: { page: 1 },
      },
    ],
  },
  {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 'test-1',
        toolName: 'read',
        output: { type: 'json', value: { price: 100 } },
      },
    ],
  },
]

async function execute(
  tool: ReturnType<typeof buildNudgeToolSet>[string],
  args: Record<string, unknown> = input,
  toolCallId = 'call-1',
  messages: ModelMessage[] = testedMessages,
) {
  const result = (await tool.execute?.(args, { toolCallId, messages })) as {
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
  it('preserves the database error cause for execution logs', async () => {
    const store = memoryStore()
    const databaseError = Object.assign(
      new Error('FOREIGN KEY constraint failed'),
      {
        code: 'SQLITE_CONSTRAINT_FOREIGNKEY',
      },
    )
    store.insertIfAbsent = async () => {
      throw databaseError
    }
    const tools = buildNudgeToolSet({ conversationId: 'chat', store })
    const failure = await execute(tools.create_schedule).catch(
      (error: Error) => error,
    )
    expect(failure).toBeInstanceOf(Error)
    expect((failure as Error).cause).toBe(databaseError)
  })

  it('refuses to save or register an untested task', async () => {
    const store = memoryStore()
    let synced = false
    const tools = buildNudgeToolSet({
      conversationId: 'chat',
      store,
      sync: {
        request: async () => {
          synced = true
        },
        notify: () => {},
      },
    })
    await expect(
      execute(tools.create_schedule, input, 'untested', []),
    ).rejects.toThrow('实际试运行')
    expect(await store.list()).toEqual([])
    expect(synced).toBe(false)
  })

  it('waits for a delayed Python result and creates without a model-supplied call ID', async () => {
    const store = memoryStore()
    const events: string[] = []
    const started = Promise.withResolvers<void>()
    const completed = Promise.withResolvers<void>()
    const tools = buildNudgeToolSet({
      conversationId: 'sdk-chat',
      store,
      sync: {
        request: async () => {
          events.push('alarm')
        },
        notify: () => {},
      },
    })
    let step = 0
    const model = new MockLanguageModelV3({
      doGenerate: async () => {
        const call =
          step++ === 0
            ? {
                toolName: 'run_python',
                toolCallId: 'chatcmpl-tool-b6d340114569d50e',
                input: JSON.stringify({
                  skill_id: 'trigger-finance-audit',
                  script_path: 'scripts/trigger.py',
                }),
              }
            : step === 2
              ? {
                  toolName: 'create_schedule',
                  toolCallId: 'create-1',
                  input: JSON.stringify({
                    ...input,
                    query: '执行会计处取数',
                    suggestedName: '会计处定时取数',
                  }),
                }
              : undefined
        return {
          content: call
            ? [{ type: 'tool-call' as const, ...call }]
            : [{ type: 'text' as const, text: '已创建' }],
          finishReason: {
            unified: call ? ('tool-calls' as const) : ('stop' as const),
            raw: undefined,
          },
          usage: {
            inputTokens: {
              total: 1,
              noCache: 1,
              cacheRead: undefined,
              cacheWrite: undefined,
            },
            outputTokens: { total: 1, text: 1, reasoning: undefined },
          },
          warnings: [],
        }
      },
    })
    const agent = new ToolLoopAgent({
      model,
      stopWhen: stepCountIs(3),
      tools: {
        ...tools,
        run_python: tool({
          inputSchema: z.object({
            skill_id: z.string(),
            script_path: z.string(),
          }),
          execute: async () => {
            events.push('test')
            expect(await store.list()).toEqual([])
            started.resolve()
            await completed.promise
            return {
              isError: false,
              status: 'exited',
              exitCode: 0,
              stdoutTruncated: false,
              standardOutput: JSON.stringify({
                success: true,
                request_id: 'accepted-1',
                processed: 0,
                results: [],
              }),
            }
          },
        }),
      },
    })
    const pending = agent.generate({ prompt: '每天早上9点执行会计处取数' })
    await started.promise
    expect(await store.list()).toEqual([])
    expect(events).toEqual(['test'])
    completed.resolve()
    const result = await pending
    expect(result.text).toBe('已创建')
    expect(events).toEqual(['test', 'alarm'])
    expect(await store.list()).toHaveLength(1)
  })

  it('ignores guessed legacy call IDs and creates from actual history', async () => {
    const store = memoryStore()
    const tools = buildNudgeToolSet({
      conversationId: 'legacy-id',
      store,
      sync: { request: async () => {}, notify: () => {} },
    })
    const schema = tools.create_schedule.inputSchema as z.ZodType
    const parsed = schema.parse({
      ...input,
      testToolCallId: 'call_run_python_1',
    }) as Record<string, unknown>
    expect(parsed).not.toHaveProperty('testToolCallId')
    expect((await execute(tools.create_schedule, parsed)).data.type).toBe(
      'schedule_created',
    )
    expect(await store.list()).toHaveLength(1)
  })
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

describe('schedule cancellation from chat', () => {
  it('lists IDs and waits for alarm removal before confirming cancellation', async () => {
    const store = memoryStore()
    const synced = Promise.withResolvers<void>()
    const tools = buildNudgeToolSet({
      conversationId: 'chat',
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
    const tools = buildNudgeToolSet({
      conversationId: 'chat',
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

  it('does not reactivate cancelled schedules when creation is replayed', async () => {
    const store = memoryStore()
    const tools = buildNudgeToolSet({
      conversationId: 'chat',
      store,
      sync: { request: async () => {}, notify: () => {} },
    })
    const created = (await execute(tools.create_schedule)).data
    await execute(tools.cancel_schedule, { jobId: created.jobId })
    expect(
      (await execute(tools.create_schedule, input, 'call-1', [])).data.type,
    ).toBe('schedule_inactive')
    expect((await store.get(created.jobId))?.enabled).toBe(false)
    expect(await store.list()).toHaveLength(1)
  })
})
