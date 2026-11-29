/** 保留上游按 wire 索引跟踪、累积增量和延迟结算的逻辑，直接生成 Core 模型事件。 */
import type {
  ModelAssistantMessage,
  ModelEvent,
  ModelResult,
  ModelUsage,
} from '@browseros/harness-core-api/ports/model'
import { modelCount } from '@browseros/harness-core-api/ports/model-data'
import { DeepSeekFailure } from './error'
import { DONE } from './sse'
import type {
  WireChunk,
  WireDelta,
  WireToolCallDelta,
  WireUsage,
} from './types'

type Finish = Extract<ModelResult, { status: 'completed' }>['finishReason']
type Part = ModelAssistantMessage['content'][number]
type OpenBlock = {
  readonly index: number
  readonly kind: Part['type']
  readonly fragments: string[]
  callId?: string
  name?: string
}

function malformed(): never {
  throw new DeepSeekFailure('deepseek-malformed')
}

function readChunk(payload: string) {
  let chunk: WireChunk
  try {
    chunk = JSON.parse(payload)
  } catch {
    return malformed()
  }
  if (
    !chunk ||
    typeof chunk !== 'object' ||
    !Array.isArray(chunk.choices) ||
    chunk.choices.length > 1
  )
    malformed()
  return { choice: chunk.choices[0], usage: chunk.usage }
}

function stableToolIdentity(
  previous: string | undefined,
  next: string | undefined,
) {
  if (next === undefined) return previous
  if (typeof next !== 'string' || !next || (previous && previous !== next))
    malformed()
  return next
}

/** Core 以总量记账，缓存和推理为各自总量的子集。 */
function mapUsage(usage: WireUsage): ModelUsage {
  if (!usage || typeof usage !== 'object') malformed()
  const count = (value: unknown) => {
    if (value === undefined || value === null) return null
    try {
      return modelCount(value)
    } catch {
      return malformed()
    }
  }
  const inputTokens = count(usage.prompt_tokens)
  const outputTokens = count(usage.completion_tokens)
  const cacheReadInputTokens = count(
    usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_cache_hit_tokens,
  )
  const reasoningOutputTokens = count(
    usage.completion_tokens_details?.reasoning_tokens,
  )
  if (
    (inputTokens !== null &&
      cacheReadInputTokens !== null &&
      cacheReadInputTokens > inputTokens) ||
    (outputTokens !== null &&
      reasoningOutputTokens !== null &&
      reasoningOutputTokens > outputTokens)
  )
    malformed()
  return {
    inputTokens,
    outputTokens,
    cacheReadInputTokens,
    reasoningOutputTokens,
  }
}

function mapFinishReason(reason: string): Finish {
  switch (reason) {
    case 'stop':
    case 'length':
      return reason
    case 'tool_calls':
      return 'tool-calls'
    case 'content_filter':
      return 'content-filter'
    default:
      throw new DeepSeekFailure('deepseek-finish')
  }
}

function partOf(block: OpenBlock, text: string): Part {
  if (block.kind !== 'tool-call') return { type: block.kind, text }
  if (!block.callId || !block.name) return malformed()
  return {
    type: 'tool-call',
    modelCallId: block.callId,
    toolName: block.name,
    argumentsText: text,
  }
}

export function createTranslation(maxParts: number, allowTools: boolean) {
  const order: OpenBlock[] = []
  const tools = new Map<number, OpenBlock>()
  const callIds = new Set<string>()
  let textBlock: OpenBlock | undefined
  let reasoningBlock: OpenBlock | undefined
  let published = 0
  let usage: ModelUsage = {
    inputTokens: null,
    outputTokens: null,
    cacheReadInputTokens: null,
    reasoningOutputTokens: null,
  }

  function open(kind: OpenBlock['kind']): OpenBlock {
    if (order.length >= maxParts) throw new DeepSeekFailure('deepseek-capacity')
    const block = { index: order.length, kind, fragments: [] }
    order.push(block)
    return block
  }

  function* append(block: OpenBlock, delta = ''): Generator<ModelEvent> {
    if (delta) block.fragments.push(delta)
    if (block.index < published) {
      if (delta) yield { type: 'part/delta', index: block.index, delta }
      return
    }
    // 工具身份尚未完整时保留原块顺序，等身份完整后才交付参数增量。
    for (let ready = order[published]; ready; ready = order[published]) {
      if (ready.kind === 'tool-call' && (!ready.callId || !ready.name)) return
      published++
      yield {
        type: 'part/started',
        index: ready.index,
        part: partOf(ready, ''),
      }
      for (const fragment of ready.fragments)
        yield { type: 'part/delta', index: ready.index, delta: fragment }
    }
  }

  function toolDelta(call: WireToolCallDelta) {
    if (
      !call ||
      !Number.isSafeInteger(call.index) ||
      call.index < 0 ||
      (call.type !== undefined && call.type !== 'function')
    )
      malformed()
    const fields = call.function
    if (
      fields !== undefined &&
      (!fields || typeof fields !== 'object' || Array.isArray(fields))
    )
      malformed()
    let block = tools.get(call.index)
    if (!block) {
      block = open('tool-call')
      tools.set(call.index, block)
    }
    const id = stableToolIdentity(block.callId, call.id)
    if (id && !block.callId) {
      if (callIds.has(id)) malformed()
      callIds.add(id)
      block.callId = id
    }
    const name = stableToolIdentity(block.name, fields?.name)
    if (name) block.name = name
    const args = fields?.arguments
    if (args !== undefined && typeof args !== 'string') malformed()
    return append(block, args)
  }

  function* applyDelta(delta: WireDelta) {
    if (typeof delta !== 'object' || Array.isArray(delta)) malformed()
    const { reasoning_content: reasoning, content, tool_calls: calls } = delta
    if (reasoning != null && typeof reasoning !== 'string') malformed()
    if (content != null && typeof content !== 'string') malformed()
    if (reasoning) {
      reasoningBlock ??= open('reasoning')
      yield* append(reasoningBlock, reasoning)
    }
    if (content) {
      textBlock ??= open('text')
      yield* append(textBlock, content)
    }
    if (calls === undefined) return
    if (!Array.isArray(calls) || (calls.length && !allowTools)) malformed()
    for (const call of calls) yield* toolDelta(call)
  }

  function complete(finish: string | undefined) {
    if (finish === undefined) throw new DeepSeekFailure('deepseek-truncated')
    if (published !== order.length) malformed()
    const reason = mapFinishReason(finish)
    if (
      (reason === 'tool-calls' && tools.size === 0) ||
      (reason === 'stop' && (tools.size !== 0 || !published))
    )
      malformed()
    return reason
  }

  async function* translate(
    payloads: AsyncIterable<string>,
  ): AsyncGenerator<ModelEvent, Finish> {
    let finish: string | undefined
    for await (const payload of payloads) {
      if (payload === DONE) return complete(finish)
      const chunk = readChunk(payload)
      if (chunk.usage != null) usage = mapUsage(chunk.usage)
      const choice = chunk.choice
      // 允许结束帧包含增量，随后由独立的 usage 帧补齐累计用量。
      if (choice === undefined) continue
      if (
        !choice ||
        typeof choice !== 'object' ||
        Array.isArray(choice) ||
        finish !== undefined
      )
        malformed()
      const { index, delta, finish_reason: reason } = choice
      if (index !== undefined && index !== 0) malformed()
      if (delta != null) yield* applyDelta(delta)
      if (reason != null) {
        if (typeof reason !== 'string') malformed()
        finish = reason
      }
    }
    throw new DeepSeekFailure('deepseek-truncated')
  }

  return {
    translate,
    observed: () => ({
      response: {
        role: 'assistant' as const,
        content: order
          .slice(0, published)
          .map((block) => partOf(block, block.fragments.join(''))),
      },
      usage,
    }),
  }
}
