import {
  getNextCalendarTrigger,
  getScheduledAlarmInfo,
  getScheduledAlarmJobId,
  getScheduledAlarmName,
  getScheduledRepeatAlarmName,
} from './createAlarmFromJob'
import type { ScheduledJob } from './scheduleTypes'

export interface ScheduleAlarmApi {
  getAll(): Promise<chrome.alarms.Alarm[]>
  get(name: string): Promise<chrome.alarms.Alarm | undefined>
  clear(name: string): Promise<boolean>
  create(name: string, info: chrome.alarms.AlarmCreateInfo): Promise<void>
}

async function clearAlarm(alarms: ScheduleAlarmApi, name: string) {
  await alarms.clear(name)
  if (await alarms.get(name)) throw new Error(`未能清除定时任务闹钟“${name}”`)
}

export async function clearScheduledJobAlarms(
  jobId: string,
  alarms: ScheduleAlarmApi,
) {
  const existing = await alarms.getAll()
  for (const alarm of existing) {
    if (getScheduledAlarmJobId(alarm.name) === jobId)
      await clearAlarm(alarms, alarm.name)
  }
}

async function registerTrigger(
  job: ScheduledJob,
  alarms: ScheduleAlarmApi,
  alarm?: chrome.alarms.Alarm,
) {
  const name = getScheduledAlarmName(job.id)
  const info = getScheduledAlarmInfo(job)
  if (!info) return
  if (alarm && alarm.periodInMinutes === info.periodInMinutes) {
    if (info.when === undefined || alarm.scheduledTime === info.when) return
    // Keep a due one-shot while Chrome is delivering its callback.
    if (
      alarm.scheduledTime <= Date.now() &&
      getNextCalendarTrigger(job, alarm.scheduledTime - 1) ===
        alarm.scheduledTime
    )
      return
  }
  await alarms.create(name, info)
  if (!(await alarms.get(name)))
    throw new Error(`未能注册定时任务“${job.name}”的闹钟`)
}

function expectedNames(job: ScheduledJob) {
  const names: string[] = []
  if (!job.enabled) return names
  if (job.scheduleType !== 'startup') names.push(getScheduledAlarmName(job.id))
  const repeat = getScheduledRepeatAlarmName(job)
  if (repeat) names.push(repeat)
  return names
}

/** Reconcile one saved job without interfering with edits to other jobs. */
export async function synchronizeScheduledJobAlarm(
  job: ScheduledJob,
  alarms: ScheduleAlarmApi,
) {
  const expected = expectedNames(job)
  for (const alarm of await alarms.getAll()) {
    if (
      getScheduledAlarmJobId(alarm.name) === job.id &&
      !expected.includes(alarm.name)
    ) {
      await clearAlarm(alarms, alarm.name)
    }
  }
  if (job.enabled)
    await registerTrigger(
      job,
      alarms,
      await alarms.get(getScheduledAlarmName(job.id)),
    )
}

/** Reconcile saved jobs without postponing an unchanged recurring alarm. */
export async function synchronizeScheduledAlarms(
  jobs: ScheduledJob[],
  alarms: ScheduleAlarmApi,
): Promise<void> {
  const names = new Set(jobs.flatMap(expectedNames))
  const existing = await alarms.getAll()
  for (const alarm of existing) {
    if (
      getScheduledAlarmJobId(alarm.name) !== undefined &&
      !names.has(alarm.name)
    ) {
      await clearAlarm(alarms, alarm.name)
    }
  }
  const byName = new Map(existing.map((alarm) => [alarm.name, alarm]))
  for (const job of jobs) {
    if (job.enabled)
      await registerTrigger(
        job,
        alarms,
        byName.get(getScheduledAlarmName(job.id)),
      )
  }
}
