import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelMessage } from 'ai'
import { Hono } from 'hono'
import {
  type ScheduledJobRow,
  toScheduledJob,
} from '@/modules/schedules/schedules.helpers'
import { buildNudgeToolSet } from '../../../server/src/agent/nudge-tools'
import { createScheduledJobRoutes } from '../../../server/src/api/routes/scheduled-jobs'
import { closeDb, initializeDb } from '../../../server/src/lib/db'
import { scheduleSync } from '../../../server/src/lib/schedules/schedule-sync'
import { ScheduleSyncBroker } from './scheduleSyncBroker'
import {
  type ScheduleAlarmApi,
  synchronizeScheduledAlarms,
} from './synchronizeScheduledAlarms'

// Real SQLite + HTTP/SSE handoff, with only Chrome's alarm API substituted.
test('chat creation reaches SQLite and the browser alarm before reporting success', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'browseros-schedule-test-'))
  const dbPath = join(directory, 'schedules.sqlite')
  initializeDb({ dbPath })
  const app = new Hono().route('/scheduled-jobs', createScheduledJobRoutes())
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: app.fetch })
  const baseUrl = `http://127.0.0.1:${server.port}`
  const registered = new Map<string, chrome.alarms.Alarm>()
  const errors: unknown[] = []
  const alarms: ScheduleAlarmApi = {
    getAll: async () => [...registered.values()],
    get: async (name) => registered.get(name),
    clear: async (name) => registered.delete(name),
    create: async (name, info) => {
      registered.set(name, {
        name,
        persistAcrossSessions: true,
        scheduledTime: info.when ?? Date.now(),
        periodInMinutes: info.periodInMinutes,
      })
    },
  }
  const list = async () => {
    const response = await fetch(`${baseUrl}/scheduled-jobs`)
    return (await response.json()) as { jobs: ScheduledJobRow[] }
  }
  let revisions = 0
  const broker = new ScheduleSyncBroker({
    resolveServerUrl: async () => baseUrl,
    fetch,
    reportError: (error) => errors.push(error),
    synchronize: async () => {
      await synchronizeScheduledAlarms(
        (await list()).jobs.map(toScheduledJob),
        alarms,
      )
      revisions++
    },
  })
  const running = broker.start()
  try {
    const tools = buildNudgeToolSet({ conversationId: 'isolated-http-test' })
    const invoke = tools.create_schedule.execute as unknown as (
      input: Record<string, unknown>,
      options: { toolCallId: string; messages: ModelMessage[] },
    ) => Promise<{ content: { text: string }[] }>
    const output = await invoke(
      {
        suggestedName: '商品价格监控',
        query: '每天监控商品价格，降价时给出原价、现价和优惠链接。',
        scheduleType: 'daily',
      },
      {
        toolCallId: 'create-1',
        messages: [
          { role: 'user', content: '每天监控商品价格' },
          {
            role: 'assistant',
            content: [
              {
                type: 'tool-call',
                toolCallId: 'price-test',
                toolName: 'read',
                input: {},
              },
            ],
          },
          {
            role: 'tool',
            content: [
              {
                type: 'tool-result',
                toolCallId: 'price-test',
                toolName: 'read',
                output: { type: 'json', value: { price: 100 } },
              },
            ],
          },
        ],
      },
    )
    const created = JSON.parse(output.content[0].text)
    expect(created.type).toBe('schedule_created')
    expect((await list()).jobs).toMatchObject([
      { id: created.jobId, enabled: true, scheduleTime: '09:00' },
    ])
    const initialAlarm = registered.get(`scheduled-job-${created.jobId}`)
    if (!initialAlarm) throw new Error('Missing initial alarm')
    expect(new Date(initialAlarm.scheduledTime).getHours()).toBe(9)
    expect(initialAlarm.periodInMinutes).toBeUndefined()
    expect(revisions).toBeGreaterThan(0)

    // The edit button targets that id; an update must not insert another row.
    const response = await fetch(`${baseUrl}/scheduled-jobs/${created.jobId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '商品价格监控',
        query: '新的取数指令',
        scheduleType: 'daily',
        scheduleTime: '10:30',
        enabled: true,
      }),
    })
    expect(response.ok).toBe(true)
    // An acknowledged sync acts as a barrier for queued update notifications.
    await scheduleSync.request()
    expect((await list()).jobs).toMatchObject([
      { id: created.jobId, query: '新的取数指令', scheduleTime: '10:30' },
    ])
    expect(registered.size).toBe(1)
    const alarm = registered.get(`scheduled-job-${created.jobId}`)
    if (!alarm) throw new Error('Missing alarm after update')
    expect(new Date(alarm.scheduledTime).getHours()).toBe(10)
    expect(new Date(alarm.scheduledTime).getMinutes()).toBe(30)
    expect(errors).toEqual([])

    // Conversational cancellation reaches SQLite and clears the real broker's
    // alarm before confirming success, while retaining the job/history.
    const cancel = tools.cancel_schedule.execute as typeof invoke
    const cancelled = await cancel(
      { jobId: created.jobId },
      { toolCallId: 'cancel-1', messages: [] },
    )
    expect(JSON.parse(cancelled.content[0].text).type).toBe(
      'schedule_cancelled',
    )
    expect((await list()).jobs).toMatchObject([
      { id: created.jobId, enabled: false },
    ])
    expect(registered.size).toBe(0)
  } finally {
    broker.stop()
    await running
    await server.stop(true)
    closeDb()
    if (process.platform === 'win32') Bun.gc(true)
    for (const suffix of ['', '-wal', '-shm']) {
      if (existsSync(dbPath + suffix)) unlinkSync(dbPath + suffix)
    }
    rmdirSync(directory)
  }
})
