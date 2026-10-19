import { z } from 'zod/v4'
import {
  abortableDelay,
  clampTimeout,
  defineTool,
  errorResult,
  textResult,
  throwIfAborted,
} from './framework'

// Default pause for for="time"; kept separate from the timeout so a large
// timeout can't balloon a no-value pause (a model that crams the duration
// into timeout still only pauses this long by default).
export const DEFAULT_PAUSE_MS = 2_000
const DEFAULT_WAIT_TIMEOUT_MS = 2_000
const MAX_WAIT_TIMEOUT_MS = 30_000

export const wait = defineTool({
  name: 'wait',
  description:
    '等待指定条件后继续。优先直接操作并读取差异；仅在尚无可靠界面信号时使用 wait。for="time"（默认）等待 value 指定的毫秒数；for="text" 等待指定文本出现；for="selector" 等待 CSS 选择器匹配元素。value 可省略；时间模式下默认等待 2000 毫秒，因此只传入 page 时约等待 2 秒。',
  input: z
    .object({
      page: z.number().int(),
      for: z
        .enum(['text', 'selector', 'time'])
        .default('time')
        .describe('等待的目标，默认为 "time"，即暂停指定时长。'),
      value: z
        .union([z.string(), z.number()])
        .optional()
        .describe(
          '可选。for="time" 时为暂停的毫秒数，默认为 2000；for="text"/"selector" 时为等待出现的文本片段或 CSS 选择器。',
        ),
      timeout: z
        .number()
        .optional()
        .describe('最长等待时间，单位为毫秒，默认为 2000。'),
    })
    .strict(),
  annotations: { title: '等待', readOnlyHint: true },
  handler: async (args, ctx) => {
    const timeout = clampTimeout(
      args.timeout,
      DEFAULT_WAIT_TIMEOUT_MS,
      MAX_WAIT_TIMEOUT_MS,
    )
    const value = args.value === undefined ? undefined : String(args.value)

    if (args.for === 'time') {
      const waitMs = Math.min(parseWaitMs(value, DEFAULT_PAUSE_MS), timeout)
      await abortableDelay(waitMs, ctx.signal)
      return textResult(`waited ${waitMs}ms`, {
        matched: true,
        waitedMs: waitMs,
      })
    }
    if (!value) {
      return errorResult(
        `wait: "value" is required for for="${args.for}" (the text or CSS selector to wait for). To just pause, use for="time".`,
      )
    }

    const { session } = await ctx.session.pages.getSession(args.page)
    const expression =
      args.for === 'text'
        ? `(document.body?.innerText ?? '').includes(${JSON.stringify(value)})`
        : `!!document.querySelector(${JSON.stringify(value)})`

    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
      throwIfAborted(ctx.signal)
      const result = await session.Runtime.evaluate({
        expression,
        returnByValue: true,
      })
      if (result.result?.value === true) {
        return textResult(`matched (${args.for})`, { matched: true })
      }
      await abortableDelay(
        Math.min(300, Math.max(0, deadline - Date.now())),
        ctx.signal,
      )
    }
    return textResult(`timed out after ${timeout}ms waiting for ${args.for}`, {
      matched: false,
    })
  },
})

/** Parse a millisecond pause value, falling back to `fallback` for missing or invalid input. */
export function parseWaitMs(
  value: string | undefined,
  fallback: number,
): number {
  if (value === undefined || value.trim() === '') return fallback
  const ms = Number(value)
  if (!Number.isFinite(ms) || ms < 0) return fallback
  return Math.round(ms)
}
