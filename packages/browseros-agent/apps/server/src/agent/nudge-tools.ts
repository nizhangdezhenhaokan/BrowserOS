import { type ToolSet, tool } from 'ai'
import { z } from 'zod'

// UI 控制工具只返回结构化结果，由对话界面渲染为交互卡片。
function sentinel(payload: Record<string, unknown>) {
  const text = JSON.stringify(payload)
  return {
    content: [{ type: 'text' as const, text }],
    isError: false,
  }
}

/** 预置应用已移除，仅保留与应用连接无关的定时任务建议。 */
export function buildNudgeToolSet(): ToolSet {
  return {
    suggest_schedule: tool({
      description:
        '建议将任务设为定时执行。适用于两种情况：（1）完成适合周期运行的任务（新闻、监控、报告、价格追踪、数据采集）后必须调用；（2）用户明确要求定时、自动化或重复执行当前任务时立即调用，无需再次澄清，应根据上下文推断全部参数。任务需要用户实时交互时不得调用。',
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
        }),
      toModelOutput: ({ output }) => ({
        type: 'text',
        value:
          (output as { content: { text?: string }[] }).content[0]?.text ?? '',
      }),
    }),
  }
}
