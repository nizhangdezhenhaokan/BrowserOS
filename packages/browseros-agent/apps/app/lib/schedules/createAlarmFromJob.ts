import {
  isCalendarSchedule,
  isIntervalSchedule,
  isScheduleDay,
  isScheduleTime,
} from '@browseros/shared/schedules'
import type { ScheduledJob } from './scheduleTypes'

const scheduledPrefix = 'scheduled-job-'
const repeatPrefix = 'scheduled-repeat-'
const minuteMs = 60_000

type Trigger = Pick<
  ScheduledJob,
  'scheduleType' | 'scheduleTime' | 'scheduleDay'
>

export const getScheduledAlarmName = (jobId: string) => scheduledPrefix + jobId

export function getScheduledRepeatAlarmName(
  job: Pick<ScheduledJob, 'id' | 'repeatInterval'> & Trigger,
): string | undefined {
  if (!job.repeatInterval || isIntervalSchedule(job.scheduleType)) return
  // Changing a trigger invalidates callbacks from the previous repeat alarm.
  return (
    repeatPrefix +
    JSON.stringify([
      job.id,
      job.scheduleType,
      job.scheduleTime,
      job.scheduleDay,
      job.repeatInterval,
    ])
  )
}

export function getScheduledAlarmJobId(name: string): string | undefined {
  if (name.startsWith(scheduledPrefix))
    return name.slice(scheduledPrefix.length)
  if (!name.startsWith(repeatPrefix)) return
  try {
    const values: unknown = JSON.parse(name.slice(repeatPrefix.length))
    if (Array.isArray(values) && typeof values[0] === 'string') return values[0]
  } catch {
    return
  }
}

export function getNextCalendarTrigger(
  job: Trigger,
  after = Date.now(),
): number | undefined {
  const { scheduleType, scheduleTime, scheduleDay } = job
  if (!isCalendarSchedule(scheduleType) || !isScheduleTime(scheduleTime)) return

  const cursor = new Date(after)
  const year = cursor.getFullYear()
  const month = cursor.getMonth()
  const today = cursor.getDate()
  const [hour, minute] = scheduleTime.split(':').map(Number)
  const atTime = (monthOffset: number, day: number) =>
    new Date(year, month + monthOffset, day, hour, minute)

  if (scheduleType === 'daily') {
    const candidate = atTime(0, today).getTime()
    return candidate > after ? candidate : atTime(0, today + 1).getTime()
  }

  if (!isScheduleDay(scheduleType, scheduleDay)) return
  if (scheduleType === 'weekly') {
    const offset = (scheduleDay - cursor.getDay() + 7) % 7
    const candidate = atTime(0, today + offset).getTime()
    return candidate > after
      ? candidate
      : atTime(0, today + offset + 7).getTime()
  }

  // Every date from 1 to 31 exists within the next two months.
  for (let offset = 0; offset <= 2; offset++) {
    const candidate = atTime(offset, scheduleDay)
    if (
      candidate.getMonth() === (month + offset) % 12 &&
      candidate.getTime() > after
    ) {
      return candidate.getTime()
    }
  }
}

export function getScheduledAlarmInfo(
  job: Pick<ScheduledJob, 'name' | 'scheduleInterval'> & Trigger,
  now = Date.now(),
): chrome.alarms.AlarmCreateInfo | undefined {
  if (job.scheduleType === 'startup') return
  const when = getNextCalendarTrigger(job, now)
  if (when !== undefined) return { when }
  if (
    isIntervalSchedule(job.scheduleType) &&
    job.scheduleInterval &&
    job.scheduleInterval > 0
  ) {
    const interval =
      job.scheduleInterval * (job.scheduleType === 'hourly' ? 60 : 1)
    return { delayInMinutes: interval, periodInMinutes: interval }
  }
  throw new Error(`定时任务“${job.name}”的执行时间无效`)
}

export function previewScheduledTriggers(
  job: Trigger & Pick<ScheduledJob, 'repeatInterval'>,
  now = Date.now(),
): number[] {
  const times: number[] = []
  const period = (job.repeatInterval ?? 0) * minuteMs
  let trigger = getNextCalendarTrigger(job, now)
  let repeat = Infinity
  while (trigger !== undefined && times.length < 5) {
    if (trigger <= repeat) {
      times.push(trigger)
      repeat = period > 0 ? trigger + period : Infinity
      trigger = getNextCalendarTrigger(job, trigger)
    } else {
      times.push(repeat)
      repeat += period
    }
  }
  return times
}

export async function createRepeatAlarmFromJob(
  job: ScheduledJob,
  triggeredAt: number,
) {
  const name = getScheduledRepeatAlarmName(job)
  if (!name || !job.repeatInterval) return
  const period = job.repeatInterval * minuteMs
  const elapsed = Math.max(0, Date.now() - triggeredAt)
  const when = triggeredAt + (Math.floor(elapsed / period) + 1) * period
  await chrome.alarms.create(name, {
    when,
    periodInMinutes: job.repeatInterval,
    persistAcrossSessions: job.scheduleType !== 'startup',
  })
}

export async function createAlarmFromJob(job: ScheduledJob) {
  const info = getScheduledAlarmInfo(job)
  if (info) await chrome.alarms.create(getScheduledAlarmName(job.id), info)
}
