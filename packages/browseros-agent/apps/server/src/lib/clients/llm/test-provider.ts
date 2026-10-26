/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { TIMEOUTS } from '@browseros/shared/constants/timeouts'
import type { LLMConfig } from '@browseros/shared/schemas/llm'
import { streamText } from 'ai'
import { resolveLLMConfig } from './config'
import { createLLMProvider } from './provider'

export interface ProviderTestConfig extends LLMConfig {
  model: string
  upstreamProvider?: string
}

export interface ProviderTestResult {
  success: boolean
  message: string
  responseTime?: number
}

const TEST_PROMPT = '请只回复：ok'

export async function testProviderConnection(
  config: ProviderTestConfig,
  browserosId?: string,
  runStreamText: typeof streamText = streamText,
): Promise<ProviderTestResult> {
  const startTime = performance.now()
  const abortSignal = AbortSignal.timeout(TIMEOUTS.TEST_PROVIDER)

  try {
    const resolvedConfig = await resolveLLMConfig(config, browserosId)
    const model = createLLMProvider(resolvedConfig)

    let capturedError: unknown = null
    const stream = runStreamText({
      model,
      messages: [{ role: 'user', content: TEST_PROMPT }],
      abortSignal,
      maxRetries: 0,
      onError: ({ error }) => {
        capturedError = error
      },
    })
    const chunks: string[] = []
    let completed = false
    // textStream omits error and abort events, so completion must be checked on fullStream.
    for await (const part of stream.fullStream) {
      if (part.type === 'error') throw part.error
      if (part.type === 'abort') throw new Error('模型请求已中断，请重试。')
      if (part.type === 'text-delta') chunks.push(part.text)
      if (part.type === 'finish') {
        if (part.finishReason !== 'stop') {
          throw new Error(
            `模型响应未正常完成（${part.finishReason}），请检查模型配置。`,
          )
        }
        completed = true
      }
    }
    abortSignal.throwIfAborted()
    if (capturedError) throw capturedError
    if (!completed)
      throw new Error('模型响应流未完整结束，请检查服务地址和协议兼容性。')
    const text = chunks.join('').trim()
    if (!text)
      throw new Error(
        '模型未返回有效文本，连接测试失败，请检查服务地址和模型 ID。',
      )
    const responseTime = Math.round(performance.now() - startTime)
    const preview = text.length > 100 ? `${text.slice(0, 100)}...` : text
    return {
      success: true,
      message: `连接测试成功，模型回复："${preview}"`,
      responseTime,
    }
  } catch (error) {
    const responseTime = Math.round(performance.now() - startTime)
    const errorMessage = error instanceof Error ? error.message : String(error)

    return {
      success: false,
      message: abortSignal.aborted
        ? '连接测试超时，请检查服务地址或稍后重试。'
        : `[${config.provider}] 连接测试失败：${errorMessage}`,
      responseTime,
    }
  }
}
