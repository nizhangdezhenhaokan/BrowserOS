import { getScheduledAlarmInfo } from './createAlarmFromJob'
import type { ScheduledJob } from './scheduleTypes'

export interface ScheduleAlarmApi {
  getAll(): Promise<chrome.alarms.Alarm[]>
  get(name: string): Promise<chrome.alarms.Alarm | undefined>
  clear(name: string): Promise<boolean>
  create(name: string, info: chrome.alarms.AlarmCreateInfo): Promise<void>
}

/** Reconcile saved jobs without postponing an unchanged recurring alarm. */
export async function synchronizeScheduledAlarms(
  jobs: ScheduledJob[],
  alarms: ScheduleAlarmApi,
): Promise<void> {
  const enabled = jobs.filter((job) => job.enabled)
  const names = new Set(enabled.map((job) => `scheduled-job-${job.id}`))
  const existing = await alarms.getAll()
  for (const alarm of existing) {
    if (alarm.name.startsWith('scheduled-job-') && !names.has(alarm.name)) {
      await alarms.clear(alarm.name)
      if (await alarms.get(alarm.name)) {
        throw new Error(`未能清除定时任务闹钟“${alarm.name}”`)
      }
    }
  }
  for (const job of enabled) {
    const name = `scheduled-job-${job.id}`
    const info = getScheduledAlarmInfo(job)
    const alarm = existing.find((item) => item.name === name)
    const date = alarm ? new Date(alarm.scheduledTime) : undefined
    const sameTime =
      job.scheduleType !== 'daily' ||
      `${String(date?.getHours()).padStart(2, '0')}:${String(date?.getMinutes()).padStart(2, '0')}` ===
        job.scheduleTime
    if (alarm?.periodInMinutes === info.periodInMinutes && sameTime) continue
    await alarms.create(name, info)
    if (!(await alarms.get(name))) {
      throw new Error(`未能注册定时任务“${job.name}”的闹钟`)
    }
  }
}
