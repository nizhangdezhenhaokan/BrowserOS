import {
  isCalendarSchedule,
  isIntervalSchedule,
  isScheduleDay,
  isScheduleTime,
  MAX_REPEAT_INTERVAL_MINUTES,
  MAX_SCHEDULE_RETRIES,
  SCHEDULE_TYPES,
} from '@browseros/shared/schedules'
import { z } from 'zod/v3'
import type { ScheduledJob } from './types'

const taskTypes = ['skill', 'prompt'] as const
export const weekdayNames = [
  '星期日',
  '星期一',
  '星期二',
  '星期三',
  '星期四',
  '星期五',
  '星期六',
] as const

export const scheduledTaskLabel =
  'block font-semibold text-slate-700 text-xs leading-4 dark:text-slate-200'

export const scheduledTaskInput =
  'w-full rounded-lg border-slate-200 bg-slate-50 px-3 text-xs shadow-none placeholder:text-slate-400 focus:bg-white focus-visible:border-blue-500 focus-visible:ring-0 dark:border-slate-700 dark:bg-slate-950 dark:focus:bg-slate-950'

export const scheduledTaskFormSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, '请输入定时任务名称')
      .max(100, '任务名称不能超过 100 个字符'),
    taskType: z.enum(taskTypes),
    query: z.string(),
    skillTarget: z.array(z.string()),
    skillIds: z.array(z.string()),
    skillMentions: z.array(
      z.object({
        skillId: z.string(),
        name: z.string(),
        start: z.number(),
      }),
    ),
    scheduleType: z.enum(['', ...SCHEDULE_TYPES]),
    scheduleTime: z.string(),
    scheduleInterval: z.number().optional(),
    scheduleWeekday: z.number(),
    scheduleMonthDay: z.number(),
    repeatEnabled: z.boolean(),
    repeatInterval: z.number().optional(),
    maxRetries: z.number().int().min(1).max(MAX_SCHEDULE_RETRIES).optional(),
    providerId: z.string().optional(),
    enabled: z.boolean(),
  })
  .superRefine((values, context) => {
    if (values.taskType === 'skill' && values.skillTarget.length !== 1) {
      context.addIssue({
        code: 'custom',
        path: ['skillTarget'],
        message: '请选择一个技能',
      })
    }
    if (values.taskType === 'prompt' && !values.query.trim()) {
      context.addIssue({
        code: 'custom',
        path: ['query'],
        message: '请输入提示词',
      })
    }
    if (!values.scheduleType) {
      context.addIssue({
        code: 'custom',
        path: ['scheduleType'],
        message: '请选择触发条件',
      })
      return
    }
    validateTrigger(values, context)
  })

export type ScheduledTaskFormValues = z.infer<typeof scheduledTaskFormSchema>

export function getScheduledTaskType(
  job?: ScheduledJob | null,
): ScheduledTaskFormValues['taskType'] {
  return job?.query.trim() || (job?.skillIds?.length ?? 0) > 1
    ? 'prompt'
    : 'skill'
}

function validateTrigger(
  values: ScheduledTaskFormValues,
  context: z.RefinementCtx,
) {
  const { scheduleType, scheduleTime } = values
  if (isCalendarSchedule(scheduleType) && !isScheduleTime(scheduleTime)) {
    context.addIssue({
      code: 'custom',
      path: ['scheduleTime'],
      message: '请输入有效的执行时间',
    })
  }
  if (
    scheduleType === 'weekly' &&
    !isScheduleDay('weekly', values.scheduleWeekday)
  ) {
    context.addIssue({
      code: 'custom',
      path: ['scheduleWeekday'],
      message: '请选择星期',
    })
  }
  if (
    scheduleType === 'monthly' &&
    !isScheduleDay('monthly', values.scheduleMonthDay)
  ) {
    context.addIssue({
      code: 'custom',
      path: ['scheduleMonthDay'],
      message: '请选择日期',
    })
  }
  if (isIntervalSchedule(scheduleType)) {
    const max = scheduleType === 'hourly' ? 24 : 60
    const interval = values.scheduleInterval ?? 0
    if (!Number.isInteger(interval) || interval < 1 || interval > max) {
      context.addIssue({
        code: 'custom',
        path: ['scheduleInterval'],
        message: '请输入有效的执行间隔',
      })
    }
  } else if (values.repeatEnabled) {
    const repeat = values.repeatInterval ?? 0
    if (
      !Number.isInteger(repeat) ||
      repeat < 1 ||
      repeat > MAX_REPEAT_INTERVAL_MINUTES
    ) {
      context.addIssue({
        code: 'custom',
        path: ['repeatInterval'],
        message: `循环间隔须为 1–${MAX_REPEAT_INTERVAL_MINUTES} 分钟`,
      })
    }
  }
}

export function getScheduledTaskFormValues(
  job?: ScheduledJob | null,
): ScheduledTaskFormValues {
  const skillIds = job?.skillIds ?? []
  const taskType = getScheduledTaskType(job)
  return {
    name: job?.name ?? '',
    taskType,
    query: job?.query ?? '',
    skillTarget: skillIds.length === 1 ? skillIds : [],
    skillIds: taskType === 'prompt' ? skillIds : [],
    skillMentions: taskType === 'prompt' ? (job?.skillMentions ?? []) : [],
    scheduleType:
      SCHEDULE_TYPES.find((type) => type === job?.scheduleType) ?? '',
    scheduleTime: job?.scheduleTime || '09:00',
    scheduleInterval: job?.scheduleInterval ?? 1,
    scheduleWeekday:
      job?.scheduleType === 'weekly' ? (job.scheduleDay ?? 1) : 1,
    scheduleMonthDay:
      job?.scheduleType === 'monthly' ? (job.scheduleDay ?? 1) : 1,
    repeatEnabled: !!job?.repeatInterval,
    repeatInterval: job?.repeatInterval ?? 30,
    maxRetries: job?.id ? job.maxRetries : 1,
    providerId: job?.providerId,
    enabled: job?.enabled ?? true,
  }
}
