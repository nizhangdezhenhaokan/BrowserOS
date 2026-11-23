import { tool } from 'ai'
import { z } from 'zod'
import {
  dbScheduledJobStore,
  type ScheduledJobStore,
} from '../lib/schedules/schedule-store'
import { type ScheduleSync, scheduleSync } from '../lib/schedules/schedule-sync'

function sentinel(payload: Record<string, unknown>) {
  const text = JSON.stringify(payload)
  return {
    content: [{ type: 'text' as const, text }],
    isError: false,
  }
}

export function buildScheduleToolSet(
  options: {
    store?: ScheduledJobStore
    sync?: Pick<ScheduleSync, 'request' | 'notify'>
  } = {},
) {
  const store = options.store ?? dbScheduledJobStore
  const sync = options.sync ?? scheduleSync
  const modelOutput = ({ output }: { output: unknown }) => ({
    type: 'text' as const,
    value: (output as { content: { text?: string }[] }).content[0]?.text ?? '',
  })
  return {
    list_schedules: tool({
      description:
        '列出当前浏览器的定时任务及真实 jobId、名称、指令、频率和启用状态。用户要求查看或取消任务时先查询，用准确 ID 操作，不要猜测；多个任务同名且无法确定时请用户选择。',
      inputSchema: z.object({}),
      execute: async () =>
        sentinel({
          type: 'schedule_list',
          jobs: (await store.list()).map((job) => ({
            jobId: job.id,
            name: job.name,
            query: job.query,
            scheduleType: job.scheduleType,
            scheduleTime: job.scheduleTime,
            scheduleInterval: job.scheduleInterval,
            enabled: job.enabled,
          })),
        }),
      toModelOutput: modelOutput,
    }),
    cancel_schedule: tool({
      description:
        '用户要求取消或停止某个定时任务时，使用 list_schedules 返回的准确 jobId 停用任务并清除浏览器闹钟，保留任务和执行历史。成功返回 schedule_cancelled 后才可确认取消。只停止后续调度，不中断已经开始的执行；不重新启用已取消任务。',
      inputSchema: z.object({ jobId: z.string().min(1) }),
      execute: async ({ jobId }) => {
        const job = await store.get(jobId)
        if (!job)
          throw new Error(
            '未找到此定时任务，请先用 list_schedules 查询准确的任务 ID。',
          )
        if (job.enabled) await store.upsert({ ...job, enabled: false })
        try {
          await sync.request()
        } catch (error) {
          // Keep the job disabled even if the worker is offline. Reconnecting
          // workers reconcile it; callers can safely retry the cancellation.
          sync.notify()
          throw new Error(
            `任务已停用，但浏览器尚未确认清除闹钟，不能宣称取消完成；请重试：${error instanceof Error ? error.message : String(error)}`,
          )
        }
        return sentinel({
          type: 'schedule_cancelled',
          jobId,
          name: job.name,
          enabled: false,
          message:
            '已取消后续定时执行，浏览器已确认清除闹钟。任务及执行历史已保留；已经开始的执行不会被中断。',
        })
      },
      toModelOutput: modelOutput,
    }),
  }
}
