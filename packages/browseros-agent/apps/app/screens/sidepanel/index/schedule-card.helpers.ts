import type { NudgeData } from './getMessageSegments'

export function getScheduleCardParams(data: NudgeData): URLSearchParams {
  if (data.type === 'schedule_created') {
    return new URLSearchParams({
      jobId: String(data.jobId),
      openDialog: 'true',
    })
  }
  return new URLSearchParams({
    name: String(data.suggestedName ?? '定时任务'),
    query: String(data.query ?? ''),
    scheduleType: String(data.scheduleType ?? 'daily'),
    scheduleTime: String(data.scheduleTime ?? '09:00'),
    openDialog: 'true',
  })
}
