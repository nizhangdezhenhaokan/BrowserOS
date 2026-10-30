import { afterAll, describe, expect, it, mock } from 'bun:test'
import type { ChatServerResponse } from '@/lib/schedules/getChatServerResponse'
import type { ScheduledJobRun } from '@/lib/schedules/scheduleTypes'

const handlers = new Map<
  string,
  (message: { data: { jobId: string } }) => Promise<unknown>
>()
const savedRuns: ScheduledJobRun[] = []
let response: ChatServerResponse
const job = {
  id: 'job-1',
  name: 'finance',
  query: 'finance task',
  enabled: true,
  scheduleType: 'daily' as const,
  createdAt: new Date().toISOString(),
}
mock.module('@/lib/messaging/schedules/scheduleMessages', () => ({
  onScheduleMessage: (
    name: string,
    handler: typeof handlers extends Map<string, infer V> ? V : never,
  ) => handlers.set(name, handler),
}))
mock.module('@/lib/schedules/createAlarmFromJob', () => ({
  createAlarmFromJob: async () => {},
}))
mock.module('@/lib/schedules/getChatServerResponse', () => ({
  getChatServerResponse: async () => response,
}))
mock.module('@/modules/schedules/schedules.api', () => ({
  listScheduledJobsOrNull: async () => [job],
  listScheduledJobRunsOrNull: async () => [],
  putScheduledJob: async () => {},
  putScheduledJobRun: async (run: ScheduledJobRun) => savedRuns.push(run),
}))

const originalChrome = globalThis.chrome
globalThis.chrome = {
  alarms: { onAlarm: { addListener: () => {} } },
  runtime: {
    onStartup: { addListener: () => {} },
    onInstalled: { addListener: () => {} },
  },
} as never
const { scheduledJobRuns } = await import('./scheduledJobRuns')
afterAll(() => {
  globalThis.chrome = originalChrome
})

describe('scheduled credential failure history', () => {
  it('records a credential error as failed while preserving the tool history', async () => {
    await scheduledJobRuns()
    response = {
      text: '请先在聊天中输入凭据',
      conversationId: crypto.randomUUID(),
      finalResult: '请先在聊天中输入凭据',
      executionLog: '',
      toolCalls: [
        {
          id: 'call-1',
          name: 'request_credentials',
          input: {},
          error: '定时任务没有可用凭据',
          timestamp: new Date().toISOString(),
        },
      ],
    }
    await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })
    expect(savedRuns.at(-1)).toMatchObject({
      status: 'failed',
      error: '定时任务没有可用凭据',
      toolCalls: [{ name: 'request_credentials' }],
    })

    response.toolCalls.push({
      id: 'call-2',
      name: 'request_credentials',
      input: {},
      output: { status: 'ready' },
      timestamp: new Date().toISOString(),
    })
    await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })
    expect(savedRuns.at(-1)?.status).toBe('completed')
  })
})
