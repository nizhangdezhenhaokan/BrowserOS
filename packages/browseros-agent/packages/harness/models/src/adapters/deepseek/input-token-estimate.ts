/// <reference path="./assets.d.ts" />

import { createHash } from 'node:crypto'
import type { ModelSelectionReference } from '@browseros/harness-core-api/configuration'
import type { ContextTokenEstimate } from '@browseros/harness-core-api/ports/context'
import type { ModelRequestSnapshot } from '@browseros/harness-core-api/ports/model'
import { Template } from '@huggingface/jinja'
import {
  initSync,
  Tokenizer,
} from '../../../../../../vendor/tokenizers-wasm/tokenizers_wasm.js'
import wasmFile from '../../../../../../vendor/tokenizers-wasm/tokenizers_wasm_bg.wasm' with {
  type: 'file',
}
import templateFile from '../../../assets/deepseek-v41-flash-1017/chat_template.jinja' with {
  type: 'file',
}
import tokenizerFile from '../../../assets/deepseek-v41-flash-1017/tokenizer.json' with {
  type: 'file',
}
import { serializeRequest } from './serialize'
import type { WireAssistantMessage, WireMessage } from './types'

export const DEEPSEEK_V41_FLASH_MODEL_ID = 'DeepSeek-V4.1-Flash-1017'
export const DEEPSEEK_V41_FLASH_PROMPT_REVISION =
  '08c8657f02291e11b6f6b63e0e16014f8e748518'
const estimatorId = 'deepseek-v41-flash-1017-text'
const estimatorRevision = `${DEEPSEEK_V41_FLASH_PROMPT_REVISION}:hf-jinja-0.5.13:tokenizers-wasm-1.0.0-rc.3:1`

interface FixedPromptRoute {
  readonly model: ModelSelectionReference
  readonly adapterRevision: string
  readonly maxRequestBytes: number
  /** 可信 Host 确认部署使用这版词表与模板，生成输入采用同一渲染结果。 */
  readonly promptRevision: typeof DEEPSEEK_V41_FLASH_PROMPT_REVISION
}

const unknown: ContextTokenEstimate = Object.freeze({
  estimatorId,
  estimatorRevision,
  estimatedTokens: null,
  upperBoundTokens: null,
})

async function asset(path: unknown, digest: string) {
  if (typeof path !== 'string') throw new Error('DeepSeek 计量资产未嵌入')
  const data = await Bun.file(path).arrayBuffer()
  if (
    createHash('sha256').update(new Uint8Array(data)).digest('hex') !== digest
  )
    throw new Error('DeepSeek 固定模型计量资产校验失败')
  return data
}

async function loadCounter() {
  const [wasm, vocab, prompt] = await Promise.all([
    asset(
      wasmFile,
      '4f91c1eace9c9d344374c3b84e355d8d078fde610380b2dab9fada40d3d05b96',
    ),
    asset(
      tokenizerFile,
      'c90dfa01249db1be4245780a052ede752e1361c612ac6d08e2bdada7d599476b',
    ),
    asset(
      templateFile,
      '95b7033a693b321ceaefb6f89ad07d1e0cf2b095305711f934a4ac649456739d',
    ),
  ])
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const template = new Template(decoder.decode(prompt))
  initSync({ module: wasm })
  return { template, tokenizer: Tokenizer.from_json(decoder.decode(vocab)) }
}

let counter: ReturnType<typeof loadCounter> | undefined

interface JinjaValue {
  readonly value: unknown
}

/** 补齐固定模板所用的 Python dict 合并，保留引擎 Map 的迭代顺序。 */
function dict(...maps: ReadonlyMap<string, JinjaValue>[]) {
  return Object.fromEntries(
    maps.flatMap((map) =>
      Array.from(
        map,
        ([key, value]) => [key, unwrapJinja(value.value)] as const,
      ),
    ),
  )
}

function unwrapJinja(value: unknown): unknown {
  if (value instanceof Map) return dict(value)
  if (Array.isArray(value))
    return (value as JinjaValue[]).map((item) => unwrapJinja(item.value))
  return value
}

/** 固定文本模板只计量 Jinja 和参考实现能等价编码的数据。 */
function assertPortableJson(value: unknown): void {
  if (typeof value === 'string') {
    if (/\p{Surrogate}/u.test(value)) throw new Error('文本包含未配对代理项')
  } else if (typeof value === 'number') {
    if (!Number.isSafeInteger(value))
      throw new Error('固定模板暂不计量非安全整数')
  } else if (Array.isArray(value)) {
    value.forEach(assertPortableJson)
  } else if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      if (/^(?:0|[1-9]\d*)$/.test(key))
        throw new Error('固定模板无法保证数字对象键的序列化顺序')
      assertPortableJson(key)
      assertPortableJson(item)
    }
  }
}

function parseToolArguments(text: string) {
  const value: unknown = JSON.parse(text)
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('模板需要 JSON 工具参数对象')
  for (const [part] of text.matchAll(
    /"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/gu,
  )) {
    if (!part.startsWith('"') && !/^-?(?:0|[1-9]\d*)$/.test(part))
      throw new Error('模板无法保证浮点参数在参考 JSON 编码下的格式')
  }
  return value
}

function templateMessage(message: WireMessage) {
  if (message.role !== 'assistant' || !message.tool_calls) return message
  return {
    ...message,
    tool_calls: message.tool_calls.map(({ function: tool, ...call }) => ({
      ...call,
      function: { ...tool, arguments: parseToolArguments(tool.arguments) },
    })),
  } satisfies Omit<WireAssistantMessage, 'tool_calls'> & {
    tool_calls: readonly unknown[]
  }
}

/** 对已固定的 Chat Completions 快照计量，沿用实际发送侧的 wire 编码。 */
export function createDeepSeekV41FlashInputEstimator(route: FixedPromptRoute) {
  const model = { ...route.model }
  const { adapterRevision, maxRequestBytes } = route
  if (
    route.promptRevision !== DEEPSEEK_V41_FLASH_PROMPT_REVISION ||
    model.modelId !== DEEPSEEK_V41_FLASH_MODEL_ID ||
    !model.providerId ||
    !model.providerRevision ||
    !adapterRevision ||
    !Number.isSafeInteger(maxRequestBytes) ||
    maxRequestBytes <= 0
  )
    throw new Error('DeepSeek 固定模型计量配置无效')

  return async (
    request: ModelRequestSnapshot,
    signal: AbortSignal,
  ): Promise<ContextTokenEstimate> => {
    signal.throwIfAborted()
    const { configuration } = request
    const { reasoningEffort } = configuration.settings
    if (
      configuration.model.providerId !== model.providerId ||
      configuration.model.providerRevision !== model.providerRevision ||
      configuration.model.modelId !== model.modelId ||
      configuration.adapterId !== 'deepseek-chat-completions' ||
      configuration.adapterRevision !== adapterRevision ||
      (reasoningEffort !== 'off' && reasoningEffort !== 'none')
    )
      return unknown

    try {
      const wire = serializeRequest(request)
      if (Buffer.byteLength(JSON.stringify(wire)) > maxRequestBytes)
        return unknown
      const messages = wire.messages.map(templateMessage)
      const tools = wire.tools ?? []
      assertPortableJson(messages)
      assertPortableJson(tools)
      counter ??= loadCounter()
      const { template, tokenizer } = await counter
      signal.throwIfAborted()
      const prompt = template.render({
        dict,
        messages,
        tools,
        thinking_mode: 'chat',
        add_generation_prompt: true,
      })
      // 原模板已包含 BOS/EOS，Tokenizer 只数最终输入。
      const tokens = tokenizer.encode(prompt, {
        addSpecialTokens: false,
      }).length
      signal.throwIfAborted()
      return {
        estimatorId,
        estimatorRevision,
        estimatedTokens: tokens,
        upperBoundTokens: tokens,
      }
    } catch {
      signal.throwIfAborted()
      return unknown
    }
  }
}
