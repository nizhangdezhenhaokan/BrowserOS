import { isIntervalSchedule } from '@browseros/shared/schedules'
import { weekdayNames } from './scheduled-task-form'
import type { ScheduledJob } from './types'

export function formatSchedule(job: ScheduledJob): string {
  if (job.scheduleType === 'startup') return '产品启动'
  if (job.scheduleType === 'daily' && job.scheduleTime) {
    return `每天 ${job.scheduleTime}`
  }
  if (
    job.scheduleType === 'weekly' &&
    job.scheduleTime &&
    job.scheduleDay !== undefined
  ) {
    return `每周${weekdayNames[job.scheduleDay]?.slice(-1)} ${job.scheduleTime}`
  }
  if (
    job.scheduleType === 'monthly' &&
    job.scheduleTime &&
    job.scheduleDay !== undefined
  ) {
    return `每月 ${job.scheduleDay} 日 ${job.scheduleTime}`
  }
  if (job.scheduleInterval && isIntervalSchedule(job.scheduleType)) {
    const unit = job.scheduleType === 'hourly' ? '小时' : '分钟'
    return job.scheduleInterval === 1
      ? `每${unit}执行`
      : `每 ${job.scheduleInterval} ${unit}执行`
  }
  return '未设置计划'
}
