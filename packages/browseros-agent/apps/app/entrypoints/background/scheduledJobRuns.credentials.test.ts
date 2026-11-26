import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test'
import { buildScheduledAutomationTask } from '@/lib/schedules/buildScheduledTaskMessage'
import {
  getNextCalendarTrigger,
  getScheduledAlarmName,
  getScheduledRepeatAlarmName,
} from '@/lib/schedules/createAlarmFromJob'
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
  (message: { data: { jobId?: string; runId?: string } }) => Promise<unknown>
>()
const savedRuns: ScheduledJobRun[] = []
const requests: ChatServerRequest[] = []
const chatErrors: Error[] = []
let cancelOnRequest = false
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
mock.module('@/lib/schedules/getChatServerResponse', () => ({
  getChatServerResponse: async (request: ChatServerRequest) => {
    requests.push(request)
    if (cancelOnRequest) {
      await handlers.get('cancelScheduledJobRun')?.({
        data: { runId: savedRuns[0].id },
      })
      request.signal?.throwIfAborted()
    }
    const error = chatErrors.shift()
    if (error) throw error
    return response
  },
}))
mock.module('@/modules/schedules/schedules.api', () => ({
  listScheduledJobsOrNull: async () => (serverReady ? [job] : null),
  listScheduledJobRunsOrNull: async () => [],
  putScheduledJob: async (saved: ScheduledJob) => savedJobs.push(saved),
  putScheduledJobRun: async (run: ScheduledJobRun) => savedRuns.push(run),
}))

let serverReady = true
let alarmHandler: (alarm: chrome.alarms.Alarm) => Promise<void>
let startupHandler: () => Promise<void>
let installedHandler: () => Promise<void>
const alarms = new Map<string, chrome.alarms.Alarm>()

const originalChrome = globalThis.chrome
globalThis.chrome = {
  alarms: {
    getAll: async () => [...alarms.values()],
    get: async (name: string) => alarms.get(name),
    clear: async (name: string) => alarms.delete(name),
    create: async (name: string, info: chrome.alarms.AlarmCreateInfo) => {
      alarms.set(name, {
        name,
        scheduledTime:
          info.when ?? Date.now() + (info.delayInMinutes ?? 0) * 60_000,
        periodInMinutes: info.periodInMinutes,
        persistAcrossSessions: info.persistAcrossSessions ?? true,
      })
    },
    onAlarm: {
      addListener: (listener: typeof alarmHandler) => {
        alarmHandler = listener
      },
    },
  },
  runtime: {
    onStartup: {
      addListener: (listener: typeof startupHandler) => {
        startupHandler = listener
      },
    },
    onInstalled: {
      addListener: (listener: typeof installedHandler) => {
        installedHandler = listener
      },
    },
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
  chatErrors.length = 0
  cancelOnRequest = false
  catalogReads = 0
  catalogError = undefined
  job.skillIds = undefined
  job.query = 'finance task'
  job.skillMentions = undefined
  job.scheduleType = 'daily'
  job.scheduleTime = undefined
  job.scheduleDay = undefined
  job.repeatInterval = undefined
  job.maxRetries = undefined
  job.enabled = true
  serverReady = true
  alarms.clear()
  response = {
    text: '任务完成',
    conversationId: crypto.randomUUID(),
    finalResult: '任务完成',
    executionLog: '',
    toolCalls: [],
  }
  await scheduledJobRuns()
})

describe('scheduled triggers', () => {
  it('retries a cold start until the server is ready and runs each startup task once', async () => {
    job.scheduleType = 'startup'
    job.repeatInterval = 30
    await installedHandler()
    expect(requests).toHaveLength(0)
    serverReady = false
    await startupHandler()
    const retry = alarms.get('scheduled-startup-retry')
    if (!retry) throw new Error('Missing startup retry alarm')
    expect(retry.persistAcrossSessions).toBe(false)
    serverReady = true
    await alarmHandler(retry)
    await startupHandler()
    expect(requests).toHaveLength(1)
    const repeat = getScheduledRepeatAlarmName(job)
    if (!repeat) throw new Error('Missing repeat alarm name')
    expect(alarms.get(repeat)).toMatchObject({
      periodInMinutes: 30,
      persistAcrossSessions: false,
    })
    expect(alarms.has(getScheduledAlarmName(job.id))).toBe(false)
  })

  it('rearms a weekly trigger and starts its interval only once at a coincidence', async () => {
    const due = new Date(Date.now() - 60_000)
    due.setSeconds(0, 0)
    job.scheduleType = 'weekly'
    job.scheduleDay = due.getDay()
    job.scheduleTime = [due.getHours(), due.getMinutes()]
      .map((value) => String(value).padStart(2, '0'))
      .join(':')
    job.repeatInterval = 30
    const repeat = getScheduledRepeatAlarmName(job)
    if (!repeat) throw new Error('Missing repeat alarm name')
    const primary = getScheduledAlarmName(job.id)
    await alarmHandler({
      name: repeat,
      scheduledTime: due.getTime(),
      persistAcrossSessions: true,
    })
    expect(requests).toHaveLength(0)
    await alarmHandler({
      name: primary,
      scheduledTime: due.getTime(),
      persistAcrossSessions: true,
    })
    expect(requests).toHaveLength(1)
    expect(alarms.get(primary)?.scheduledTime).toBe(getNextCalendarTrigger(job))
    expect(alarms.get(repeat)?.periodInMinutes).toBe(30)
    job.enabled = false
    await alarmHandler({
      name: repeat,
      scheduledTime: due.getTime() + 30 * 60_000,
      persistAcrossSessions: true,
    })
    expect(requests).toHaveLength(1)
  })
})

describe('scheduled skill execution', () => {
  it('does not start a paused task and accepts it after enabling', async () => {
    const run = handlers.get('runScheduledJob')
    if (!run) throw new Error('Missing manual execution handler')
    const message = { data: { jobId: job.id } }

    job.enabled = false
    expect(await run(message)).toEqual({
      success: false,
      error: '该定时任务已暂停，请先启用',
    })
    expect(requests).toHaveLength(0)
    expect(savedRuns).toHaveLength(0)

    job.enabled = true
    expect(await run(message)).toEqual({ success: true })
    expect(requests).toHaveLength(1)
    expect(savedRuns.at(-1)?.status).toBe('completed')
  })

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

  it('passes a recorded automation task reference through the normal scheduled chat request', async () => {
    Object.assign(
      job,
      buildScheduledAutomationTask({
        id: '32db7548-b731-4b62-b376-3494d08d5013',
        name: '已录制的账单查询',
        automationSessionId: 'recorded-session',
      }),
    )
    await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })
    expect(catalogReads).toBe(0)
    expect(requests[0]).toMatchObject({
      message: job.query,
      skillMentions: job.skillMentions,
    })
    expect(savedJobs.at(-1)?.skillMentions).toEqual(job.skillMentions)
  })

  it('passes a prompt task reference alongside the selected library skills', async () => {
    const automation = {
      skillId: '32db7548-b731-4b62-b376-3494d08d5013',
      name: '已录制的账单查询',
      start: 1,
      automationSessionId: 'recorded-session',
    }
    job.query = '用已录制的账单查询取数，再用财务取数核对。'
    job.skillIds = ['finance']
    job.skillMentions = [
      automation,
      {
        skillId: 'finance',
        name: '财务取数',
        start: job.query.indexOf('财务取数'),
      },
    ]
    await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })
    expect(requests[0].message).toStartWith(job.query)
    expect(requests[0].message).toContain('load_skill')
    expect(requests[0].skillMentions).toEqual([automation])
    expect(savedJobs.at(-1)?.skillMentions).toEqual(job.skillMentions)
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

describe('scheduled execution retries', () => {
  it('retries exceptions within a single run record and retains its log', async () => {
    job.maxRetries = 2
    chatErrors.push(new Error('暂时不可用'), new Error('连接断开'))
    response.executionLog = '执行完成'

    await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })

    expect(requests).toHaveLength(3)
    expect(savedRuns).toHaveLength(2)
    expect(savedRuns[1]).toMatchObject({
      id: savedRuns[0].id,
      status: 'completed',
      executionLog:
        '第 1 次执行异常：暂时不可用\n\n第 2 次执行异常：连接断开\n\n执行完成',
    })
  })

  it.each([undefined, 1, 3])(
    'records the final failure with retry limit %s',
    async (maxRetries) => {
      job.maxRetries = maxRetries
      chatErrors.push(...Array.from({ length: 4 }, () => new Error('执行异常')))

      await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })

      expect(requests).toHaveLength(1 + (maxRetries ?? 0))
      expect(savedRuns.at(-1)).toMatchObject({
        status: 'failed',
        error: '执行异常',
      })
    },
  )

  it('ends the run when the user cancels', async () => {
    job.maxRetries = 3
    cancelOnRequest = true

    await handlers.get('runScheduledJob')?.({ data: { jobId: job.id } })

    expect(requests).toHaveLength(1)
    expect(savedRuns.at(-1)).toMatchObject({
      status: 'failed',
      error: 'Cancelled by user',
    })
  })
})

describe('scheduled credential failure history', () => {
  it('records a credential error as failed while preserving the tool history', async () => {
    job.maxRetries = 3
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
    expect(requests).toHaveLength(1)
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
