/** 校验规范模型事件，并按块位置重建最终回复。 */
import type {
  ModelAssistantMessage,
  ModelResult,
  ModelRun,
} from '@browseros/harness-core-api/ports/model'
import {
  modelCount,
  modelRecord,
  modelString,
  parseModelPart,
  parseModelResult,
} from '@browseros/harness-core-api/ports/model-data'
import { keys } from '../access/execution-data'
import { captureToolJson, sameToolData } from '../tools/tool-json'

type Part = ModelAssistantMessage['content'][number]
type OpenPart = { readonly part: Part; readonly chunks: string[] }

/** 保留工具参数原文与块顺序，拼接一次后与最终回复核对。 */
function closePart({ part, chunks }: OpenPart): Part {
  const suffix = chunks.join('')
  if (part.type === 'tool-call')
    return { ...part, argumentsText: part.argumentsText + suffix }
  return { ...part, text: part.text + suffix }
}

/** 取消或首个错误后仍读到 EOF，避免有背压的适配器无法退出。 */
export async function drainModelEvents(
  run: ModelRun,
  maxBytes: number,
  maxParts: number,
  onFault: (source: 'protocol' | 'stream', cause: unknown) => void,
): Promise<ModelResult | null> {
  let result: ModelResult | null = null
  let remainingBytes = maxBytes
  let invalid = false
  const parts: OpenPart[] = []
  try {
    const events = run.events
    const iterator = events[Symbol.asyncIterator]
    for await (const raw of {
      [Symbol.asyncIterator]: () => Reflect.apply(iterator, events, []),
    }) {
      if (invalid) continue
      try {
        if (result !== null) throw new Error('模型 settled 之后还有事件')
        const captured = captureToolJson(raw, remainingBytes)
        if (captured.status !== 'captured' || captured.bytes === null)
          throw new Error('模型事件不是有效的有限 JSON')
        remainingBytes -= captured.bytes
        const event = modelRecord(captured.value)
        switch (event.type) {
          case 'part/started':
            keys(event, ['type', 'index', 'part'])
            if (parts.length >= maxParts || event.index !== parts.length)
              throw new Error('模型块序号或数量无效')
            parts.push({ part: parseModelPart(event.part), chunks: [] })
            break
          case 'part/delta': {
            keys(event, ['type', 'index', 'delta'])
            const open = parts[modelCount(event.index)]
            if (open === undefined) throw new Error('模型增量引用了未开始的块')
            open.chunks.push(modelString(event.delta))
            break
          }
          case 'settled': {
            keys(event, ['type', 'result'])
            // SQLite 与监督器校验同一结果结构，此处另核对流中的原始内容。
            const settled = parseModelResult(event.result)
            if (!sameToolData(parts.map(closePart), settled.response.content))
              throw new Error('模型最终回复与事件流不一致')
            result = settled
            parts.length = 0
            break
          }
          default:
            throw new Error('未知模型事件')
        }
      } catch (cause) {
        invalid = true
        parts.length = 0
        onFault('protocol', cause)
      }
    }
    if (!invalid && result === null)
      onFault('protocol', new Error('模型流缺少 settled'))
  } catch (cause) {
    onFault('stream', cause)
  }
  return result
}
