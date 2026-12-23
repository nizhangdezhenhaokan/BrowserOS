import { describe, expect, test } from 'bun:test'
import { getScheduledRepeatAlarmName } from './createAlarmFromJob'
import type { ScheduledJob } from './scheduleTypes'
import {
  type ScheduleAlarmApi,
  synchronizeScheduledAlarms,
} from './synchronizeScheduledAlarms'

function job(overrides: Partial<ScheduledJob> = {}): ScheduledJob {
  return {
    id: 'job-1',
    name: '商品价格监控',
    query: '每天检查价格',
    scheduleType: 'daily',
    scheduleTime: '09:00',
    enabled: true,
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }
}

function alarmApi(initial: chrome.alarms.Alarm[] = []) {
  const rows = new Map(initial.map((alarm) => [alarm.name, alarm]))
  const created: string[] = []
  const api: ScheduleAlarmApi = {
    getAll: async () => [...rows.values()],
    get: async (name) => rows.get(name),
    clear: async (name) => rows.delete(name),
    create: async (name, info) => {
      created.push(name)
      rows.set(name, {
        name,
        persistAcrossSessions: true,
        scheduledTime:
          info.when ?? Date.now() + (info.delayInMinutes ?? 0) * 60_000,
        periodInMinutes: info.periodInMinutes,
      })
    },
  }
  return { rows, created, api }
}

describe('synchronizeScheduledAlarms', () => {
  test('registers a saved chat job without rendering or clicking a card', async () => {
    const { rows, created, api } = alarmApi()
    await synchronizeScheduledAlarms([job()], api)
    const alarm = rows.get('scheduled-job-job-1')
    if (!alarm) throw new Error('Missing alarm')
    expect(new Date(alarm.scheduledTime).getHours()).toBe(9)
    expect(new Date(alarm.scheduledTime).getMinutes()).toBe(0)
    expect(alarm.periodInMinutes).toBeUndefined()
    expect(created).toEqual(['scheduled-job-job-1'])
    // Worker reconnects and unrelated writes must not keep postponing alarms.
    await synchronizeScheduledAlarms([job()], api)
    expect(created).toHaveLength(1)
  })

  test('keeps only repeats belonging to the current trigger', async () => {
    const configured = job({ repeatInterval: 30 })
    const repeat = getScheduledRepeatAlarmName(configured)
    if (!repeat) throw new Error('Missing repeat alarm name')
    const { rows, api } = alarmApi([
      { name: repeat, scheduledTime: 1, persistAcrossSessions: true },
    ])
    await synchronizeScheduledAlarms([configured], api)
    expect(rows.has(repeat)).toBe(true)
    await synchronizeScheduledAlarms(
      [{ ...configured, scheduleType: 'startup' }],
      api,
    )
    expect(rows.size).toBe(0)
  })

  test('updates time and interval under the same alarm id', async () => {
    const { rows, created, api } = alarmApi()
    await synchronizeScheduledAlarms([job()], api)
    await synchronizeScheduledAlarms([job({ scheduleTime: '10:30' })], api)
    const alarm = rows.get('scheduled-job-job-1')
    if (!alarm) throw new Error('Missing alarm')
    expect(new Date(alarm.scheduledTime).getHours()).toBe(10)
    expect(new Date(alarm.scheduledTime).getMinutes()).toBe(30)
    await synchronizeScheduledAlarms(
      [job({ scheduleType: 'hourly', scheduleInterval: 2 })],
      api,
    )
    expect(rows.get('scheduled-job-job-1')?.periodInMinutes).toBe(120)
    await synchronizeScheduledAlarms(
      [job({ scheduleType: 'hourly', scheduleInterval: 2 })],
      api,
    )
    expect(created).toHaveLength(3)
    expect(rows.size).toBe(1)
  })

  test('removes deleted or disabled task alarms while preserving other alarms', async () => {
    const { rows, api } = alarmApi([
      {
        name: 'scheduled-job-deleted',
        scheduledTime: 1,
        persistAcrossSessions: true,
      },
      {
        name: 'scheduled-job-job-1',
        scheduledTime: 1,
        persistAcrossSessions: true,
      },
      {
        name: 'unrelated-alarm',
        scheduledTime: 1,
        persistAcrossSessions: true,
      },
    ])
    await synchronizeScheduledAlarms([job({ enabled: false })], api)
    expect([...rows.keys()]).toEqual(['unrelated-alarm'])
  })

  test('fails the handoff when alarm registration throws or creates no alarm', async () => {
    const { api } = alarmApi()
    api.create = async () => {
      throw new Error('Alarm quota exceeded')
    }
    await expect(synchronizeScheduledAlarms([job()], api)).rejects.toThrow(
      'Alarm quota exceeded',
    )
    api.create = async () => {}
    await expect(synchronizeScheduledAlarms([job()], api)).rejects.toThrow(
      '未能注册',
    )
  })

  test('does not acknowledge cancellation while a stale alarm remains', async () => {
    const { api } = alarmApi([
      {
        name: 'scheduled-job-deleted',
        scheduledTime: 1,
        persistAcrossSessions: true,
      },
    ])
    api.clear = async () => false
    await expect(synchronizeScheduledAlarms([], api)).rejects.toThrow(
      '未能清除',
    )
  })

  test('rejects an invalid schedule instead of silently skipping its alarm', async () => {
    const { api } = alarmApi()
    await expect(
      synchronizeScheduledAlarms([job({ scheduleTime: '25:00' })], api),
    ).rejects.toThrow('执行时间无效')
    await expect(
      synchronizeScheduledAlarms(
        [job({ scheduleType: 'minutes', scheduleInterval: 0 })],
        api,
      ),
    ).rejects.toThrow('执行时间无效')
  })
})
