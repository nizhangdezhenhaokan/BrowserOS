/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { AGENT_LIMITS } from '@browseros/shared/constants/limits'
import { type ModelMessage, pruneMessages } from 'ai'
import { logger } from '../lib/logger'
import { stripBinaryContent } from './compaction/content'
import {
  estimateTokens,
  estimateTotalTokens,
  getCurrentTokenCount,
  type StepWithUsage,
} from './compaction/tokens'

export type { StepWithUsage }
export { estimateTokens, estimateTotalTokens, getCurrentTokenCount }

export interface CompactionConfig {
  contextWindow: number
}

export interface CompactionBudget {
  /** 排除无效配置值后，实际采用的上下文窗口大小。 */
  contextWindow: number
  /** 估算出的提示词 Token 数超过该值时，开始执行上下文压缩。 */
  threshold: number
  /** `prepareStep` 无法直接看到的系统提示词和工具 Schema 开销。 */
  overhead: number
}

/**
 * 根据上下文窗口大小计算唯一的压缩触发阈值。
 *
 * reserve 用来给模型本轮回复预留空间。它最多只能占上下文窗口的一半，
 * 避免小上下文模型得到负数预算；overhead 也设置了上限，避免固定开销
 * 本身就超过触发阈值，导致每一步都永久触发压缩。
 *
 * `contextWindowSize` 是客户端传来的可选数字，因此这里可能收到 0、负数、
 * 小数或 NaN。如果不校验，这些值可能产生一个让所有请求都超限的阈值。
 * 判断条件使用 `>= 1` 而不是 `> 0`，因为小于 1 的数向下取整后会变成 0。
 */
export function computeBudget(contextWindow: number): CompactionBudget {
  const window =
    Number.isFinite(contextWindow) && contextWindow >= 1
      ? Math.floor(contextWindow)
      : AGENT_LIMITS.DEFAULT_CONTEXT_WINDOW
  const reserve = Math.min(
    AGENT_LIMITS.COMPACTION_RESERVE_TOKENS,
    Math.floor(window * 0.5),
  )
  const overhead = Math.min(
    AGENT_LIMITS.COMPACTION_FIXED_OVERHEAD,
    Math.floor(window * 0.4),
  )
  return { contextWindow: window, threshold: window - reserve, overhead }
}

/**
 * 从最旧的消息开始删除，直到对话记录不再超出预算。
 * 始终保留第一条消息，并尽可能保留能够放入预算的最长一段近期消息。
 *
 * 这个函数只会在所有工具调用都已被清除后执行，因此它不会像普通滑动窗口那样
 * 把工具调用和工具结果拆散：此时已经没有工具调用配对需要维护了。之所以还需要
 * 这一步，是因为 SDK 的剪枝无法继续缩减普通用户文本和助手文本，而清除工具交互后，
 * 对话中剩下的正是这些纯文本消息。
 *
 * 此处分别估算每条消息再求和，而不是一次估算整个消息数组，因此每条消息都会
 * 各自向上取整。结果可能略微偏大，但在避免上下文超限时，偏大是更安全的方向。
 */
function dropOldestMessages(
  messages: ModelMessage[],
  threshold: number,
  overhead: number,
): ModelMessage[] {
  if (messages.length <= 2) return messages

  const costs = messages.map((message) => estimateTokens([message]))
  let budget = threshold - overhead - costs[0]
  let start = messages.length

  for (let i = messages.length - 1; i >= 1; i--) {
    if (costs[i] > budget) break
    budget -= costs[i]
    start = i
  }

  if (start >= messages.length) {
    return [messages[0], messages[messages.length - 1]]
  }
  return [messages[0], ...messages.slice(start)]
}

/**
 * 创建 `prepareStep` 回调，确保一次智能体运行始终处于模型上下文窗口以内。
 *
 * 该策略刻意保持简单，并遵循 AI SDK 的压缩指南：一个触发阈值、
 * 一条主要压缩路径，以及一套结果确定的兜底路径。
 *
 * 系统提示词不会在这里被删除。它作为智能体的 `instructions` 传给模型，
 * 与 `prepareStep` 接收到的 `messages` 相互独立；本回调也不会返回或修改它，
 * 所以无论压缩多少次，系统提示词都会原样保留。它只参与 Token 预算计算，
 * 并被计入 overhead 固定开销。
 */
export function createCompactionPrepareStep(
  userConfig?: Partial<CompactionConfig>,
) {
  const { contextWindow, threshold, overhead } = computeBudget(
    userConfig?.contextWindow ?? AGENT_LIMITS.DEFAULT_CONTEXT_WINDOW,
  )
  const keepRecent = AGENT_LIMITS.COMPACTION_PRUNE_KEEP_RECENT_MESSAGES

  logger.info('Compaction configured', {
    contextWindow,
    threshold,
    overhead,
    keepRecentMessages: keepRecent,
  })

  return async ({
    messages,
    steps,
  }: {
    messages: ModelMessage[]
    steps: ReadonlyArray<StepWithUsage>
  }): Promise<{ messages: ModelMessage[] }> => {
    const currentTokens = getCurrentTokenCount(steps, messages, overhead)
    if (currentTokens <= threshold) {
      return { messages }
    }

    // 主压缩路径：先去除二进制载荷，再让 SDK 清理推理内容，以及较旧的
    // 工具调用、工具结果和审批片段。使用 SDK 剪枝是为了确保工具调用
    // 与对应的工具结果始终成对保留或成对删除。
    const compacted = pruneMessages({
      messages: stripBinaryContent(messages),
      reasoning: 'all',
      toolCalls: `before-last-${keepRecent}-messages`,
      emptyMessages: 'remove',
    })

    const compactedTokens = estimateTotalTokens(compacted, overhead)
    if (compactedTokens <= threshold) {
      logger.info('Compacted context', {
        currentTokens,
        compactedTokens,
        threshold,
        before: messages.length,
        after: compacted.length,
      })
      return { messages: compacted }
    }

    // 兜底路径分两步执行：第一步，清除所有仍然保留的工具交互。
    const cleared = pruneMessages({
      messages: compacted,
      reasoning: 'all',
      toolCalls: 'all',
      emptyMessages: 'remove',
    })

    const clearedTokens = estimateTotalTokens(cleared, overhead)
    if (clearedTokens <= threshold) {
      logger.warn('Compaction cleared all tool calls', {
        currentTokens,
        compactedTokens,
        clearedTokens,
        threshold,
        before: messages.length,
        after: cleared.length,
      })
      return { messages: cleared }
    }

    // 此时剩下的是 SDK 剪枝无法继续缩减的纯文本，因此只能删除整条旧消息。
    // 如果没有这一步，请求仍可能超过模型限制，并被模型服务商拒绝。
    const floor = dropOldestMessages(cleared, threshold, overhead)
    const floorTokens = estimateTotalTokens(floor, overhead)

    logger.warn('Compaction dropped oldest messages', {
      currentTokens,
      compactedTokens,
      clearedTokens,
      floorTokens,
      threshold,
      before: messages.length,
      after: floor.length,
      // 如果单条消息本身就大于上下文窗口，删除其他整条消息也无法缩小它。
      // 记录该状态，可以明确诊断超限原因，而不是只得到模型服务商的笼统错误。
      stillOverBudget: floorTokens > threshold,
    })

    return { messages: floor }
  }
}
