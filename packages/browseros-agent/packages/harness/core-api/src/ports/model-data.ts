/** Core 与 Storage 共用的模型数据边界。输入由各调用方先捕获为有限 JSON。 */
import { ToolInvocationStatusSchema } from '@browseros/harness-protocol/app/item'
import { TurnErrorSchema } from '@browseros/harness-protocol/app/turn'
import type {
  JsonObject,
  JsonValue,
} from '@browseros/harness-protocol/rpc/types'
import type {
  ModelAssistantMessage,
  ModelCallIdentity,
  ModelConfigurationSnapshot,
  ModelGenerationSettings,
  ModelMessage,
  ModelRequestSnapshot,
  ModelResult,
} from './model'

export function modelRecord(value: JsonValue | undefined): JsonObject {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('模型数据需要 JSON 对象')
  return value
}

export function modelFields<Key extends string>(
  raw: JsonValue | undefined,
  fields: readonly Key[],
): Record<Key, JsonValue> {
  const data = modelRecord(raw)
  if (
    Object.keys(data).length !== fields.length ||
    fields.some((key) => !Object.hasOwn(data, key))
  )
    throw new Error('模型数据字段不匹配')
  return data as Record<Key, JsonValue>
}

export function modelString(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0))
    throw new Error('模型字符串字段无效')
  return value
}

export function modelCount(value: unknown, minimum = 0): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < minimum
  )
    throw new Error('模型计数字段无效')
  return value
}

export function parseModelSelection(raw: JsonValue | undefined) {
  const fields = ['providerId', 'providerRevision', 'modelId'] as const
  const model = modelFields(raw, fields)
  for (const key of fields) modelString(model[key])
  return model as ModelConfigurationSnapshot['model']
}

export function parseModelCall(raw: JsonValue | undefined): ModelCallIdentity {
  const call = modelFields(raw, ['modelRequestId', 'attempt', 'purpose'])
  modelString(call.modelRequestId)
  modelCount(call.attempt, 1)
  const purpose = modelRecord(call.purpose)
  if (purpose.type === 'step') {
    modelFields(purpose, ['type', 'step'])
    modelCount(purpose.step, 1)
  } else if (purpose.type === 'compaction') {
    modelFields(purpose, ['type'])
  } else {
    throw new Error('未知模型调用用途')
  }
  return call as unknown as ModelCallIdentity
}

export function parseModelSettings(
  raw: JsonValue | undefined,
): ModelGenerationSettings {
  const settings = modelFields(raw, [
    'maxOutputTokens',
    'temperature',
    'reasoningEffort',
    'stop',
  ])
  modelCount(settings.maxOutputTokens, 1)
  if (settings.temperature !== null && typeof settings.temperature !== 'number')
    throw new Error('模型 temperature 无效')
  if (settings.reasoningEffort !== null) modelString(settings.reasoningEffort)
  if (
    !Array.isArray(settings.stop) ||
    settings.stop.some((value) => typeof value !== 'string')
  )
    throw new Error('模型停止序列无效')
  return settings as unknown as ModelGenerationSettings
}

export function parseModelConfiguration(
  raw: JsonValue | undefined,
): ModelConfigurationSnapshot {
  const config = modelFields(raw, [
    'model',
    'adapterId',
    'adapterRevision',
    'settings',
    'capabilities',
  ])
  parseModelSelection(config.model)
  modelString(config.adapterId)
  modelString(config.adapterRevision)
  const settings = parseModelSettings(config.settings)
  const capabilities = modelFields(config.capabilities, [
    'contextWindowTokens',
    'maxOutputTokens',
    'toolCalls',
    'reasoning',
  ])
  if (capabilities.contextWindowTokens !== null)
    modelCount(capabilities.contextWindowTokens, 1)
  if (
    capabilities.maxOutputTokens !== null &&
    modelCount(capabilities.maxOutputTokens, 1) < settings.maxOutputTokens
  )
    throw new Error('请求超过已准备的模型输出上限')
  if (
    typeof capabilities.toolCalls !== 'boolean' ||
    typeof capabilities.reasoning !== 'boolean'
  )
    throw new Error('模型能力标记无效')
  return config as unknown as ModelConfigurationSnapshot
}

export function parseModelPart(
  raw: JsonValue | undefined,
): ModelAssistantMessage['content'][number] {
  const part = modelRecord(raw)
  switch (part.type) {
    case 'text':
    case 'reasoning':
      return {
        type: part.type,
        text: modelString(modelFields(part, ['type', 'text']).text, true),
      }
    case 'tool-call': {
      const tool = modelFields(part, [
        'type',
        'modelCallId',
        'toolName',
        'argumentsText',
      ])
      return {
        type: 'tool-call',
        modelCallId: modelString(tool.modelCallId),
        toolName: modelString(tool.toolName),
        argumentsText: modelString(tool.argumentsText, true),
      }
    }
    default:
      throw new Error('未知模型内容块')
  }
}

function modelContent(raw: JsonValue, textOnly: boolean): void {
  if (!Array.isArray(raw)) throw new Error('模型内容必须为数组')
  for (const value of raw) {
    if (textOnly && modelRecord(value).type !== 'text')
      throw new Error('此消息仅支持文本')
    parseModelPart(value)
  }
}

/** 请求与内部历史都复用角色、内容和工具结算状态校验。 */
export function parseModelMessage(value: JsonValue): ModelMessage {
  const message = modelRecord(value)
  switch (message.role) {
    case 'user':
    case 'assistant':
      modelContent(
        modelFields(message, ['role', 'content']).content,
        message.role === 'user',
      )
      break
    case 'tool': {
      const feedback = modelFields(message, [
        'role',
        'modelCallId',
        'invocationId',
        'status',
        'content',
      ])
      const status = ToolInvocationStatusSchema.parse(feedback.status)
      if (
        status === 'prepared' ||
        status === 'authorized' ||
        status === 'dispatched'
      )
        throw new Error('模型反馈需要工具结算')
      modelString(feedback.modelCallId)
      modelString(feedback.invocationId)
      modelContent(feedback.content, true)
      break
    }
    default:
      throw new Error('未知模型消息角色')
  }
  return message as unknown as ModelMessage
}

/** 请求仅携带规范消息、工具描述和固定配置。 */
export function parseModelRequest(
  raw: JsonValue | undefined,
): ModelRequestSnapshot {
  const request = modelFields(raw, ['call', 'configuration', 'input'])
  parseModelCall(request.call)
  parseModelConfiguration(request.configuration)
  const input = modelFields(request.input, [
    'instructions',
    'messages',
    'tools',
    'toolChoice',
  ])
  modelContent(input.instructions, true)
  if (
    !Array.isArray(input.messages) ||
    !Array.isArray(input.tools) ||
    (input.toolChoice !== 'none' &&
      (input.toolChoice !== 'auto' || input.tools.length === 0))
  )
    throw new Error('模型输入形状无效')
  for (const value of input.messages) parseModelMessage(value)
  for (const value of input.tools) {
    const tool = modelFields(value, ['name', 'description', 'inputSchema'])
    modelString(tool.name)
    modelString(tool.description, true)
    modelRecord(tool.inputSchema)
  }
  return request as unknown as ModelRequestSnapshot
}

function verifyUsage(raw: JsonValue | undefined) {
  const usage = modelFields(raw, [
    'inputTokens',
    'outputTokens',
    'cacheReadInputTokens',
    'reasoningOutputTokens',
  ])
  for (const [totalKey, subsetKey] of [
    ['inputTokens', 'cacheReadInputTokens'],
    ['outputTokens', 'reasoningOutputTokens'],
  ] as const) {
    const total = usage[totalKey] === null ? null : modelCount(usage[totalKey])
    const subset =
      usage[subsetKey] === null ? null : modelCount(usage[subsetKey])
    if (total !== null && subset !== null && subset > total)
      throw new Error('模型用量子集超过总量')
  }
}

/** 核对模型规范结果；流与最终回复的比对仍由监督器负责。 */
export function parseModelResult(raw: JsonValue | undefined): ModelResult {
  const result = modelRecord(raw)
  const fields = [
    'status',
    'response',
    'usage',
    'providerRequestId',
    'error',
  ] as const
  const response = modelFields(result.response, ['role', 'content'])
  if (response.role !== 'assistant' || !Array.isArray(response.content))
    throw new Error('模型回复形状无效')
  const content = response.content.map(parseModelPart)
  verifyUsage(result.usage)
  if (result.providerRequestId !== null) modelString(result.providerRequestId)
  switch (result.status) {
    case 'completed': {
      modelFields(result, [...fields, 'finishReason'])
      const hasTools = content.some((part) => part.type === 'tool-call')
      const reason = result.finishReason
      if (
        result.error !== null ||
        (reason !== 'stop' &&
          reason !== 'tool-calls' &&
          reason !== 'length' &&
          reason !== 'content-filter') ||
        (reason === 'stop' && hasTools) ||
        (reason === 'tool-calls' && !hasTools)
      )
        throw new Error('模型完成原因与回复不一致')
      break
    }
    case 'failed': {
      modelFields(result, fields)
      const error = modelFields(result.error, [
        'code',
        'message',
        'retryAfterMs',
      ])
      if (
        !TurnErrorSchema.safeParse({ code: error.code, message: error.message })
          .success
      )
        throw new Error('模型失败摘要无效')
      if (error.retryAfterMs !== null) modelCount(error.retryAfterMs)
      break
    }
    case 'cancelled':
      modelFields(result, fields)
      if (result.error !== null) throw new Error('模型取消结果携带错误摘要')
      break
    default:
      throw new Error('未知模型结果')
  }
  return result as unknown as ModelResult
}
