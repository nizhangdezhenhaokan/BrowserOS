/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { AGENT_LIMITS } from '@browseros/shared/constants/limits'
import type {
  AssistantContent,
  ModelMessage,
  ToolContent,
  UserContent,
} from 'ai'
import { estimateToolResultOutput } from './content'

export interface StepWithUsage {
  usage?: {
    inputTokens?: number | undefined
    outputTokens?: number | undefined
  }
}

/**
 * 每个 Token 对应的估算字符数。AI SDK 的压缩指南建议使用 4，
 * 但浏览器对话中包含大量标记文本和 JSON 工具参数，实际分词更接近
 * 每 3 个字符一个 Token，因此这里采用 3。
 */
const CHARS_PER_TOKEN = 3

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function estimateUserContent(content: UserContent): {
  chars: number
  images: number
} {
  if (typeof content === 'string') {
    return { chars: content.length, images: 0 }
  }

  let chars = 0
  let images = 0

  for (const part of content) {
    if (part.type === 'text') {
      chars += part.text.length
    } else if (part.type === 'image' || part.type === 'file') {
      images++
    }
  }

  return { chars, images }
}

function estimateAssistantContent(content: AssistantContent): {
  chars: number
  images: number
} {
  if (typeof content === 'string') {
    return { chars: content.length, images: 0 }
  }

  let chars = 0
  let images = 0

  for (const part of content) {
    switch (part.type) {
      case 'text':
      case 'reasoning':
        chars += part.text.length
        break
      case 'tool-call':
        chars += safeJsonStringify(part.input).length
        break
      case 'tool-result': {
        const estimate = estimateToolResultOutput(part.output)
        chars += estimate.chars
        images += estimate.images
        break
      }
      case 'tool-approval-request':
        chars += part.approvalId.length + part.toolCallId.length
        break
      case 'file':
        images++
        break
    }
  }

  return { chars, images }
}

function estimateToolContent(content: ToolContent): {
  chars: number
  images: number
} {
  let chars = 0
  let images = 0

  for (const part of content) {
    if (part.type === 'tool-result') {
      const estimate = estimateToolResultOutput(part.output)
      chars += estimate.chars
      images += estimate.images
    } else {
      chars += part.approvalId.length
      if (part.reason) {
        chars += part.reason.length
      }
    }
  }

  return { chars, images }
}

/**
 * 估算一组消息所占用的 Token 数量。
 *
 * 图片使用固定的单张图片 Token 成本计算，而不是按照编码后的字符串长度计算。
 * 因此，一张 base64 截图只计算模型处理图片的大致成本，不会被当成几十万个字符。
 * 这也是这里不能直接使用指南中 `JSON.stringify(messages).length / 4` 的原因。
 */
export function estimateTokens(
  messages: ModelMessage[],
  imageTokenEstimate: number = AGENT_LIMITS.COMPACTION_IMAGE_TOKEN_ESTIMATE,
): number {
  let chars = 0
  let imageCount = 0

  for (const msg of messages) {
    let estimate = { chars: 0, images: 0 }

    switch (msg.role) {
      case 'system':
        estimate = { chars: msg.content.length, images: 0 }
        break
      case 'user':
        estimate = estimateUserContent(msg.content)
        break
      case 'assistant':
        estimate = estimateAssistantContent(msg.content)
        break
      case 'tool':
        estimate = estimateToolContent(msg.content)
        break
    }

    chars += estimate.chars
    imageCount += estimate.images
  }

  return Math.ceil(chars / CHARS_PER_TOKEN) + imageCount * imageTokenEstimate
}

/**
 * 估算完整提示词大小，并加上 `prepareStep` 无法看到的固定开销。
 *
 * `prepareStep` 只能接收到对话消息；系统提示词和工具 Schema 是通过其他参数
 * 单独传递的，在这里不可见。如果只估算 messages，每个请求都可能少计算
 * 上万 Token。
 */
export function estimateTotalTokens(
  messages: ModelMessage[],
  overheadTokens: number,
): number {
  return estimateTokens(messages) + overheadTokens
}

/**
 * 计算当前提示词大小，并优先使用模型服务商返回的实际 Token 统计。
 *
 * 如果上一步返回了 usage，其中已经包含系统提示词和工具 Schema。
 * 但该统计之后新追加的消息（例如最新网页快照）并未包含在内，
 * 所以需要单独估算这些尾部消息，再加到服务商报告值上。
 */
export function getCurrentTokenCount(
  steps: ReadonlyArray<StepWithUsage>,
  messages: ModelMessage[],
  overheadTokens: number,
): number {
  const lastStep = steps.at(-1)
  const reportedInput = lastStep?.usage?.inputTokens

  if (reportedInput == null || reportedInput <= 0) {
    return estimateTotalTokens(messages, overheadTokens)
  }

  const base = reportedInput + (lastStep?.usage?.outputTokens ?? 0)
  const lastAssistantIndex = messages.findLastIndex(
    (message) => message.role === 'assistant',
  )
  if (lastAssistantIndex === -1) {
    return base
  }

  let trailingTokens = 0
  for (let i = messages.length - 1; i > lastAssistantIndex; i--) {
    if (messages[i].role === 'system') continue
    trailingTokens += estimateTokens([messages[i]])
  }

  return base + trailingTokens
}
