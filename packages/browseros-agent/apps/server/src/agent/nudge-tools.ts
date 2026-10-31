import { createHash } from 'node:crypto'
import { type ToolSet, tool } from 'ai'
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

const scheduleInput = z.object({
  query: z
    .string()
    .trim()
    .min(1)
    .describe('完整的定时任务指令，包括后续执行所需的上下文'),
  suggestedName: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe('简短且能说明用途的任务名称'),
  scheduleType: z.enum(['daily', 'hourly', 'minutes']).describe('执行频率'),
  scheduleTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional()
    .describe('每日执行时间 HH:MM，默认 09:00，使用浏览器本地时区'),
  scheduleInterval: z
    .number()
    .int()
    .min(1)
    .max(60)
    .optional()
    .describe('每隔几小时或几分钟执行，默认 1'),
})

export function buildNudgeToolSet(options: {
  conversationId: string
  providerId?: string
  store?: ScheduledJobStore
  sync?: Pick<ScheduleSync, 'request' | 'notify'>
}): ToolSet {
  const store = options.store ?? dbScheduledJobStore
  const sync = options.sync ?? scheduleSync
  const modelOutput = ({ output }: { output: unknown }) => ({
    type: 'text' as const,
    value: (output as { content: { text?: string }[] }).content[0]?.text ?? '',
  })
  return {
    create_schedule: tool({
      description:
        '当用户明确要求定时、每天、每小时等重复执行任务时，调用此工具直接创建并启用定时任务。会保存任务并等待浏览器确认闹钟。成功后才可以告知已创建，失败时如实说明原因。没有要求定时执行时使用 suggest_schedule 提建议，不能擅自创建。',
      inputSchema: scheduleInput,
      execute: async (args, { toolCallId }) => {
        // Retrying the same tool call cannot create a second job or undo edits.
        const id = `chat-${createHash('sha256')
          .update(JSON.stringify([options.conversationId, toolCallId]))
          .digest('hex')}`
        let inserted = false
        try {
          const saved = await store.insertIfAbsent({
            id,
            name: args.suggestedName,
            query: args.query,
            scheduleType: args.scheduleType,
            scheduleTime:
              args.scheduleType === 'daily'
                ? (args.scheduleTime ?? '09:00')
                : null,
            scheduleInterval:
              args.scheduleType === 'daily'
                ? null
                : (args.scheduleInterval ?? 1),
            enabled: true,
            providerId: options.providerId ?? null,
          })
          inserted = saved !== null
          const job = saved ?? (await store.get(id))
          if (!job) throw new Error('定时任务未保存成功。')
          await sync.request()
          return sentinel({
            type: 'schedule_created',
            jobId: job.id,
            suggestedName: job.name,
            query: job.query,
            scheduleType: job.scheduleType,
            scheduleTime: job.scheduleTime,
            scheduleInterval: job.scheduleInterval,
            enabled: job.enabled,
            message:
              '定时任务已保存，浏览器已同步闹钟。设置按钮仅编辑此任务，无需再次创建或保存。',
          })
        } catch (error) {
          if (inserted) {
            await store.remove(id)
            sync.notify()
          }
          throw new Error(
            `定时任务创建未完成，不能告知用户已创建：${error instanceof Error ? error.message : String(error)}`,
          )
        }
      },
      toModelOutput: modelOutput,
    }),
    suggest_schedule: tool({
      description:
        '完成适合周期运行的任务（新闻、监控、报告、价格追踪、数据采集）后，建议用户设为定时执行。仅返回建议卡片，不保存、不创建任务，不得宣称已创建。用户已明确要求定时执行时必须改用 create_schedule。任务需要实时交互时不得调用。',
      inputSchema: z.object({
        query: z.string().describe('要定时执行的用户原始请求'),
        suggestedName: z
          .string()
          .describe('简短且能说明用途的定时任务名称，例如“早间新闻简报”'),
        scheduleType: z.enum(['daily', 'hourly']).describe('任务执行频率'),
        scheduleTime: z
          .string()
          .optional()
          .describe('每日任务的建议执行时间，使用 HH:MM 格式，例如 "09:00"。'),
      }),
      execute: async (args) =>
        sentinel({
          type: 'schedule_suggestion',
          query: args.query,
          suggestedName: args.suggestedName,
          scheduleType: args.scheduleType,
          scheduleTime: args.scheduleTime ?? '09:00',
          message:
            '这只是定时任务建议，尚未创建任务。用户保存配置后才创建，不得宣称已创建。',
        }),
      toModelOutput: modelOutput,
    }),
  }
}
