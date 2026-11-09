import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import type {
  ChatServerRequest,
  ChatServerResponse,
} from '@/lib/schedules/getChatServerResponse'
import type {
  ScheduledJob,
  ScheduledJobRun,
} from '@/lib/schedules/scheduleTypes'
import type { SkillCatalog } from '@/modules/skills/skills.api'

const handlers = new Map<
  string,
  (message: { data: { jobId: string } }) => Promise<unknown>
>()
const savedRuns: ScheduledJobRun[] = []
const requests: ChatServerRequest[] = []
const savedJobs: ScheduledJob[] = []
let catalogError: Error | undefined
let catalogReads = 0
const skills: SkillCatalog['skills'] = [
  { id: 'finance', name: '财务取数', description: '', path: '', enabled: true },
  { id: 'summary', name: '报表汇总', description: '', path: '', enabled: true },
]
let response: ChatServerResponse
const job: ScheduledJob = {
  id: 'job-1',
  name: 'finance',
  query: 'finance task',
  enabled: true,
  scheduleType: 'daily' as const,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}
mock.module('@/lib/browseros/helpers', () => ({
  getAgentServerUrl: async () => 'http://localhost:9105',
}))
mock.module('@/modules/skills/skills.api', () => ({
  requestSkills: async () => {
    catalogReads++
    if (catalogError) throw catalogError
    return { skills }
  },
}))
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
  getChatServerResponse: async (request: ChatServerRequest) => {
    requests.push(request)
    return response
  },
}))
mock.module('@/modules/schedules/schedules.api', () => ({
  listScheduledJobsOrNull: async () => [job],
  listScheduledJobRunsOrNull: async () => [],
  putScheduledJob: async (saved: ScheduledJob) => savedJobs.push(saved),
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

beforeEach(async () => {
  savedRuns.length = 0
  savedJobs.length = 0
  requests.length = 0
  catalogReads = 0
  catalogError = undefined
  job.skillIds = undefined
  response = {
    text: '任务完成',
    conversationId: crypto.randomUUID(),
    finalResult: '任务完成',
    executionLog: '',
    toolCalls: [],
  }
  await scheduledJobRuns()
})

describe('scheduled skill execution', () => {
  it('runs old tasks without requiring a skill catalog', async () => {
    await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })
    expect(catalogReads).toBe(0)
    expect(requests[0].message).toBe(job.query)
    expect(savedRuns.at(-1)?.status).toBe('completed')
  })

  it('adds selected skills and preserves the original job when finishing', async () => {
    job.skillIds = ['finance', 'summary']
    await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })
    expect(requests[0].message).toContain('财务取数')
    expect(requests[0].message).toContain('报表汇总')
    expect(savedJobs.at(-1)).toMatchObject({
      query: 'finance task',
      skillIds: ['finance', 'summary'],
    })
    expect(savedJobs.at(-1)?.lastRunAt).toBeDefined()
  })

  it('records an unavailable skill as failed before calling the agent', async () => {
    job.skillIds = ['deleted']
    await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })
    expect(requests).toHaveLength(0)
    expect(savedRuns.at(-1)?.status).toBe('failed')
    expect(savedRuns.at(-1)?.error).toContain('deleted')
  })

  it('records skill service errors without starting the task', async () => {
    job.skillIds = ['finance']
    catalogError = new Error('技能服务不可用')
    await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })
    expect(requests).toHaveLength(0)
    expect(savedRuns.at(-1)).toMatchObject({
      status: 'failed',
      error: '无法读取任务指定的技能：技能服务不可用',
    })
  })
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
