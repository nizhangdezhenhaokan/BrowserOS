/** 从 DeepSeek Harness 提取消息及工具反馈编码，直接消费 Core 的固定请求。 */
import type {
  ModelMessage,
  ModelRequestSnapshot,
} from '@browseros/harness-core-api/ports/model'
import type { WireMessage, WireRequest, WireTool } from './types'

function flattenText(
  blocks: readonly { type: string; text?: string }[],
): string {
  return blocks
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
}

function serializeMessages(
  messages: readonly ModelMessage[],
  passReasoning: boolean,
): WireMessage[] {
  return messages.map((message): WireMessage => {
    switch (message.role) {
      case 'user':
        return { role: 'user', content: flattenText(message.content) }
      case 'tool':
        return {
          role: 'tool',
          tool_call_id: message.modelCallId,
          content: flattenText(message.content) || '(no output)',
        }
      case 'assistant': {
        const reasoning = message.content
          .filter((part) => part.type === 'reasoning')
          .map((part) => part.text)
          .join('')
        const toolCalls = message.content
          .filter((part) => part.type === 'tool-call')
          .map((part) => ({
            id: part.modelCallId,
            type: 'function' as const,
            function: { name: part.toolName, arguments: part.argumentsText },
          }))
        return {
          role: 'assistant',
          content: flattenText(message.content),
          ...(passReasoning && reasoning
            ? { reasoning_content: reasoning }
            : {}),
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        }
      }
      default:
        throw new Error('DeepSeek 消息角色无效')
    }
  })
}

export function serializeRequest({
  configuration,
  input,
}: ModelRequestSnapshot): WireRequest {
  const { reasoningEffort, maxOutputTokens, temperature, stop } =
    configuration.settings
  const disabled = reasoningEffort === 'off' || reasoningEffort === 'none'
  const tools: WireTool[] =
    input.toolChoice === 'auto'
      ? input.tools.map((tool) => {
          if (tool.inputSchema.type !== 'object')
            throw new Error('DeepSeek 工具参数需要 object Schema')
          return {
            type: 'function',
            function: {
              name: tool.name,
              description: tool.description,
              parameters: tool.inputSchema,
            },
          }
        })
      : []
  const instructions = flattenText(input.instructions)
  const messages = serializeMessages(
    input.messages,
    tools.length !== 0 && !disabled,
  )
  if (instructions) messages.unshift({ role: 'system', content: instructions })

  return {
    model: configuration.model.modelId,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(tools.length ? { tools } : {}),
    ...(disabled ? { thinking: { type: 'disabled' } } : {}),
    ...(reasoningEffort === 'low' ||
    reasoningEffort === 'high' ||
    reasoningEffort === 'max'
      ? { thinking: { type: 'enabled' }, reasoning_effort: reasoningEffort }
      : {}),
    ...(temperature !== null ? { temperature } : {}),
    ...(stop.length ? { stop: [...stop] } : {}),
    max_tokens: maxOutputTokens,
  }
}
