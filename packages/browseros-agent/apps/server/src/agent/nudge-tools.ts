import { createHash } from 'node:crypto'
import { type ToolSet, tool } from 'ai'
import { z } from 'zod'
import {
  dbScheduledJobStore,
  type ScheduledJobStore,
} from '../lib/schedules/schedule-store'
import { type ScheduleSync, scheduleSync } from '../lib/schedules/schedule-sync'
import { assertScheduleTestSucceeded } from './schedule-preflight'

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
  testToolCallId: z
    .string()
    .min(1)
    .describe(
      '本轮对话中实际试运行该任务成功的工具调用 ID，必须是执行任务的结果，不能是 load_skill、request_credentials 或定时任务管理工具。先验证必要参数、登录和服务可用，再创建。',
    ),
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
        '用户明确要求定时执行时，先按完整任务指令实际执行一次，确认参数、登录凭据、权限和服务可用，再用成功结果的 testToolCallId 创建并启用任务。缺少参数先请用户补充；账号密码通过 request_credentials 专用表单获取，禁止写入 query。试运行会实际执行任务，先向用户说明；涉及发送、付款、删除等不可逆动作时，使用服务提供的无副作用验证，无法验证时先说明并澄清，不能为了测试擅自执行。只执行加载技能或获取凭据不能创建。会核验真实工具结果并等待浏览器确认闹钟，返回 schedule_created 后才可告知已创建。没有要求定时执行时用 suggest_schedule，不能擅自创建。',
      inputSchema: scheduleInput,
      execute: async (args, { toolCallId, messages }) => {
        // Retrying the same tool call cannot create a second job or undo edits.
        const id = `chat-${createHash('sha256')
          .update(JSON.stringify([options.conversationId, toolCallId]))
          .digest('hex')}`
        let inserted = false
        try {
          // A replay preserves the original job and user edits, without running
          // a financial trigger twice or re-enabling a cancelled schedule.
          const existing = await store.get(id)
          if (!existing)
            assertScheduleTestSucceeded(messages, args.testToolCallId)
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
          if (!job.enabled) {
            return sentinel({
              type: 'schedule_inactive',
              jobId: job.id,
              message: '此任务已停用，未重新启用或创建。',
            })
          }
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
              '任务已通过本次试运行并保存，浏览器已同步闹钟。试运行只验证当前条件，后续执行仍需要浏览器运行、凭据有效和服务可用。设置按钮仅编辑此任务，无需再次创建或保存。',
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
