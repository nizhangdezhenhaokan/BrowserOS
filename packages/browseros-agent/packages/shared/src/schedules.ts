export const SCHEDULE_TYPES = [
  'startup',
  'daily',
  'weekly',
  'monthly',
  'hourly',
  'minutes',
] as const

export type ScheduleType = (typeof SCHEDULE_TYPES)[number]

export interface ScheduledSkillMention {
  skillId: string
  name: string
  /** UTF-16 offset into the saved prompt. */
  start: number
}

export const MAX_REPEAT_INTERVAL_MINUTES = 1440
export const MAX_SCHEDULE_RETRIES = 3

export function isCalendarSchedule(
  type: unknown,
): type is 'daily' | 'weekly' | 'monthly' {
  return type === 'daily' || type === 'weekly' || type === 'monthly'
}

export function isIntervalSchedule(
  type: unknown,
): type is 'hourly' | 'minutes' {
  return type === 'hourly' || type === 'minutes'
}

export function isScheduleTime(time: unknown): time is string {
  return typeof time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/u.test(time)
}

export function isScheduleDay(
  type: 'weekly' | 'monthly',
  day: unknown,
): day is number {
  return (
    typeof day === 'number' &&
    Number.isInteger(day) &&
    (type === 'weekly' ? day >= 0 && day <= 6 : day >= 1 && day <= 31)
  )
}
