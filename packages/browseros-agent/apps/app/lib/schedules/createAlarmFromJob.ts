import type { ScheduledJob } from './scheduleTypes'

const getNextScheduledTime = (timeString: string, now: number): number => {
  const [hours, minutes] = timeString.split(':').map(Number)
  const scheduled = new Date(now)

  scheduled.setHours(hours, minutes, 0, 0)

  // If time has passed today, schedule for tomorrow
  if (scheduled.getTime() <= now) {
    scheduled.setDate(scheduled.getDate() + 1)
  }

  return scheduled.getTime()
}

export function getScheduledAlarmInfo(
  job: ScheduledJob,
  now = Date.now(),
): chrome.alarms.AlarmCreateInfo {
  if (
    job.scheduleType === 'daily' &&
    job.scheduleTime &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(job.scheduleTime)
  ) {
    return {
      when: getNextScheduledTime(job.scheduleTime, now),
      periodInMinutes: 24 * 60, // Repeat every 24 hours
    }
  }
  if (
    job.scheduleType !== 'daily' &&
    job.scheduleInterval &&
    job.scheduleInterval > 0
  ) {
    const intervalInMinutes =
      job.scheduleInterval * (job.scheduleType === 'hourly' ? 60 : 1)
    return {
      delayInMinutes: intervalInMinutes,
      periodInMinutes: intervalInMinutes,
    }
  }
  throw new Error(`定时任务“${job.name}”的执行时间无效`)
}

export const createAlarmFromJob = async (job: ScheduledJob) => {
  await chrome.alarms.create(
    `scheduled-job-${job.id}`,
    getScheduledAlarmInfo(job),
  )
}
