import { TOOL_LIMITS } from '@browseros/shared/constants/limits'
import { z } from 'zod/v4'
import { clampTimeout, defineTool, errorResult, textResult } from './framework'
import { writeTempToolOutputFile } from './output-file'
import { wrapUntrusted } from './trust-boundary'

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TIMEOUT_MS = 30_000

// Ceiling for the opt-in `maxChars`: a caller may pull up to this much of a large
// result inline instead of having it spilled to a local file. The default inline
// size stays small (INLINE_PAGE_CONTENT_MAX_CHARS) so ordinary results do not
// flood the model's context.
const MAX_INLINE_OVERRIDE_CHARS = 200_000

const DESCRIPTION = `通过 CDP Runtime.evaluate 在页面上下文中执行 JavaScript。适合读取页面状态，或运行不便使用 read/grep 完成的小型 DOM 脚本。通过返回值读取执行结果。\`timeout\` 最多为 30000 毫秒；耗时更长的页面任务应先在页面中启动，再通过多次短调用轮询结果，避免一次长时间执行。超过直接返回长度限制的结果会被截断，完整文本会写入本地文件，远程 MCP 客户端无法读取该文件路径；应仅返回所需内容，或增大 \`maxChars\` 以直接接收更多内容。`

export const evaluate = defineTool({
  name: 'evaluate',
  description: DESCRIPTION,
  input: z
    .object({
      page: z.number().int().describe('来自 `tabs` 的页面 ID。'),
      code: z
        .string()
        .describe(
          '在页面中执行的 JavaScript 代码，支持异步操作，使用 `return` 返回结果。',
        ),
      timeout: z
        .number()
        .optional()
        .describe(
          '最长执行时间，单位为毫秒，上限为 30000，超出时会被限制为该值。超过 30 秒的任务应先在页面中启动，再通过多次短调用轮询结果。',
        ),
      maxChars: z
        .number()
        .optional()
        .describe(
          '直接返回的结果字符数上限，默认为 5000，最大为 200000。超出后会截断结果，并将完整文本写入本地文件；远程 MCP 客户端无法读取该路径，可增大此值以直接接收更多内容。',
        ),
    })
    .strict(),
  annotations: {
    title: '在页面中运行 JavaScript',
    destructiveHint: true,
    openWorldHint: true,
  },
  handler: async (args, ctx) => {
    const { session } = await ctx.session.pages.getSession(args.page)
    const timeout = clampTimeout(
      args.timeout,
      DEFAULT_TIMEOUT_MS,
      MAX_TIMEOUT_MS,
    )
    const result = await session.Runtime.evaluate({
      expression: wrapAsAsyncIife(args.code),
      returnByValue: true,
      awaitPromise: true,
      timeout,
      userGesture: true,
    })

    if (result.exceptionDetails) {
      return errorResult(
        `evaluate: ${
          result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text
        }`,
      )
    }

    const value = result.result?.value ?? result.result?.description
    const text = value === undefined ? 'undefined' : safeStringify(value)
    const origin = ctx.session.pages.getInfo(args.page)?.url ?? 'unknown'
    const inlineLimit = resolveInlineLimit(args.maxChars)
    if (text.length > inlineLimit) {
      const excerpt = text.slice(0, inlineLimit)
      const wrappedText = wrapUntrusted(text, origin)
      const contentLength = wrappedText.length
      try {
        const path = await writeTempToolOutputFile({
          toolName: 'evaluate',
          extension: 'txt',
          content: wrappedText,
        })
        return textResult(
          [
            wrapUntrusted(excerpt, origin),
            `Evaluate result truncated at ${inlineLimit} chars. Full result (${text.length} chars) saved to: ${path}`,
          ].join('\n\n'),
          {
            page: args.page,
            contentLength,
            writtenToFile: true,
            path,
          },
        )
      } catch (error) {
        const saveError = error instanceof Error ? error.message : String(error)
        return textResult(
          [
            wrapUntrusted(excerpt, origin),
            `Evaluate result truncated at ${inlineLimit} chars. Full result (${text.length} chars) could not be saved to a BrowserOS output file: ${saveError}`,
          ].join('\n\n'),
          {
            page: args.page,
            contentLength,
            writtenToFile: false,
            outputWriteFailed: true,
            error: saveError,
          },
        )
      }
    }

    return textResult(wrapUntrusted(text, origin), {
      page: args.page,
      value,
    })
  },
})

function wrapAsAsyncIife(code: string): string {
  return `(async () => {\n${code}\n})()`
}

function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? String(value)
  } catch {
    return String(value)
  }
}

/**
 * Resolves the inline size budget: the caller's `maxChars` capped at
 * `MAX_INLINE_OVERRIDE_CHARS`, or the small default when unset. A result larger
 * than this is truncated inline and its full text spilled to a file. Measured in
 * the same units as `String.length` (UTF-16 code units) to match the inline limit.
 */
export function resolveInlineLimit(maxChars: number | undefined): number {
  if (maxChars === undefined) return TOOL_LIMITS.INLINE_PAGE_CONTENT_MAX_CHARS
  return Math.min(Math.max(0, Math.floor(maxChars)), MAX_INLINE_OVERRIDE_CHARS)
}
