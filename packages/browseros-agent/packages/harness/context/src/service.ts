/** 组装固定的模型输入与来源；外部容量估算只借用冻结的请求。 */
import { Buffer } from 'node:buffer'
import { isDeepStrictEqual } from 'node:util'
import { parseNativeDriverData } from '@browseros/harness-core-api/configuration-data'
import type {
  ContextAssemblyRequest,
  ContextAssemblyResult,
  ContextDataContribution,
  ContextHistorySnapshot,
  ContextHistoryUnit,
  ContextInstruction,
  ContextLimits,
  ContextMeasurement,
  ContextProvenance,
  ContextService,
  ContextTokenEstimate,
  ContextToolContribution,
} from '@browseros/harness-core-api/ports/context'
import type {
  ModelInput,
  ModelMessage,
  ModelRequestSnapshot,
  ModelTextPart,
} from '@browseros/harness-core-api/ports/model'
import {
  modelCount,
  modelFields,
  modelRecord,
  modelString,
  parseModelCall,
  parseModelConfiguration,
  parseModelPart,
  parseModelSelection,
} from '@browseros/harness-core-api/ports/model-data'
import { parseTurnConfigurationFields } from '@browseros/harness-core-api/preset-data'
import { DriverDescriptorSchema } from '@browseros/harness-protocol/app/capabilities'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import { captureJson, contextDigest, freezeData, parseSource } from './data'
import { captureHistory, compactableRegions } from './history'

export { contextDigest } from './data'

export const CONTEXT_ASSEMBLY_REVISION = 'context-v1'

export interface ContextServiceDependencies {
  /** 估算器依据精确模型、适配器及最终输入计量，缺少可保证上界时返回 null。 */
  readonly estimateTokens: (
    request: ModelRequestSnapshot,
    signal: AbortSignal,
  ) => Promise<ContextTokenEstimate>
  readonly now: () => number
  /** 由可信运行 owner 调度绝对期限，返回本次注销句柄。 */
  readonly scheduleDeadline: (at: number, onDue: () => void) => () => void
}

type Blocked = Extract<ContextAssemblyResult, { status: 'blocked' }>
const failures = {
  'invalid-history': [
    'CONTEXT_INVALID_HISTORY',
    '内部历史与本次执行或来源配对不一致',
  ],
  unsupported: ['CONTEXT_UNSUPPORTED', '上下文组装配置或贡献不受支持'],
  capacity: ['CONTEXT_CAPACITY', '上下文超出本次容量'],
  'token-count-unknown': [
    'CONTEXT_UNMEASURED',
    '无法确认完整输入的 token 上界',
  ],
} as const

function blocked(
  reason: Blocked['reason'],
  measurement: ContextMeasurement | null = null,
): Blocked {
  const [code, message] = failures[reason]
  return freezeData({
    status: 'blocked',
    reason,
    error: { code, message },
    measurement,
  })
}

function readData<T, Key extends keyof T>(input: T, key: Key): T[Key] {
  const property = Object.getOwnPropertyDescriptor(input, key)
  if (!property?.enumerable || !Object.hasOwn(property, 'value'))
    throw new Error('上下文输入需要已物化的数据字段')
  return property.value
}

function parseText(raw: JsonValue) {
  if (!Array.isArray(raw) || raw.length === 0)
    throw new Error('上下文贡献缺少原文')
  for (const value of raw) {
    const part = parseModelPart(value)
    if (part.type !== 'text' || part.text.length === 0)
      throw new Error('上下文贡献需要非空文本')
  }
  return raw as unknown as readonly [ModelTextPart, ...ModelTextPart[]]
}

function parseInstructions(
  raw: JsonValue,
  agent: ContextAssemblyRequest['turnConfiguration']['agent'],
): readonly ContextInstruction[] {
  if (!Array.isArray(raw)) throw new Error('上下文指令需要有序列表')
  return raw.map((value) => {
    const record = modelFields(value, ['source', 'content'])
    const source = parseSource(record.source)
    const content = parseText(record.content)
    if (
      source.type !== 'platform-instruction' &&
      source.type !== 'skill' &&
      source.type !== 'agent-definition'
    )
      throw new Error('上下文指令来源不受支持')
    if (
      source.type === 'agent-definition' &&
      !isDeepStrictEqual(source.definition, agent)
    )
      throw new Error('上下文指令不属于当前 Agent 定义')
    if (source.digest !== contextDigest(content))
      throw new Error('上下文指令摘要不匹配')
    return { source, content }
  })
}

function parseData(raw: JsonValue): readonly ContextDataContribution[] {
  if (!Array.isArray(raw)) throw new Error('上下文数据需要有序列表')
  return raw.map((value) => {
    const record = modelFields(value, ['source', 'content'])
    const source = parseSource(record.source)
    const content = parseText(record.content)
    if (
      (source.type !== 'resource' && source.type !== 'runtime-fact') ||
      source.digest !== contextDigest(content)
    )
      throw new Error('上下文数据来源或摘要不匹配')
    return { source, content }
  })
}

function parseTools(raw: JsonValue): readonly ContextToolContribution[] {
  if (!Array.isArray(raw)) throw new Error('上下文工具需要有序列表')
  const names = new Set<string>()
  return raw.map((value) => {
    const record = modelFields(value, ['source', 'definition'])
    const source = parseSource(record.source)
    const definition = modelFields(record.definition, [
      'name',
      'description',
      'inputSchema',
    ])
    const name = modelString(definition.name)
    modelString(definition.description, true)
    modelRecord(definition.inputSchema)
    if (
      source.type !== 'tool-definition' ||
      source.toolName !== name ||
      source.digest !== contextDigest(definition) ||
      names.has(name)
    )
      throw new Error('上下文工具名称、摘要或唯一性不匹配')
    names.add(name)
    return {
      source,
      definition:
        definition as unknown as ContextToolContribution['definition'],
    }
  })
}

function captureAssembly(request: ContextAssemblyRequest, profileId: string) {
  const data = modelRecord(
    captureJson({
      call: readData(request, 'call'),
      model: readData(request, 'model'),
      configuration: readData(request, 'turnConfiguration'),
      revision: readData(request, 'assemblyRevision'),
      limits: readData(request, 'limits'),
      instructions: readData(request, 'instructions'),
      data: readData(request, 'data'),
      tools: readData(request, 'tools'),
      toolChoice: readData(request, 'toolChoice'),
    }),
  )
  if (data.revision !== CONTEXT_ASSEMBLY_REVISION)
    throw new Error('未知上下文组装规则')
  const call = parseModelCall(data.call)
  const configuration = parseModelConfiguration(data.model)
  const turn = parseTurnConfigurationFields(data.configuration)
  // 核对接纳配置的同一可选技能和 MCP 绑定，正文只经工具反馈进入历史。
  const driver = parseNativeDriverData(turn.driver)
  DriverDescriptorSchema.parse({
    kind: driver.kind,
    capabilities: driver.capabilities,
  })
  if (
    call.purpose.type !== 'step' ||
    driver.kind !== 'native-loop' ||
    turn.profileId !== profileId ||
    !isDeepStrictEqual(configuration.model, parseModelSelection(driver.model))
  )
    throw new Error('上下文组装与已接纳模型不一致')
  modelString(turn.revision)
  const agentRef = modelFields(turn.agent, ['agentDefinitionId', 'revision'])
  const agent = {
    agentDefinitionId: modelString(agentRef.agentDefinitionId),
    revision: modelString(agentRef.revision),
  }
  const limits = modelFields(data.limits, [
    'maxInputTokens',
    'maxInputBytes',
    'maxMessages',
    'maxTools',
    'maxInstructionParts',
    'maxMetadataBytes',
  ])
  for (const limit of Object.values(limits)) modelCount(limit)
  const tools = parseTools(readData(data, 'tools'))
  const instructions = parseInstructions(readData(data, 'instructions'), agent)
  if (
    turn.preset &&
    instructions.filter(({ source }) => source.type === 'agent-definition')
      .length !== 1
  )
    throw new Error('Preset Turn 需要唯一的固定 Agent 指令来源')
  const toolChoice = data.toolChoice
  if (toolChoice !== 'none' && (toolChoice !== 'auto' || tools.length === 0))
    throw new Error('上下文工具选择与可见工具不一致')
  return {
    call,
    step: call.purpose.step,
    configuration,
    limits: limits as ContextLimits,
    instructions,
    data: parseData(readData(data, 'data')),
    tools,
    toolChoice: toolChoice as ModelInput['toolChoice'],
  }
}

type Assembly = ReturnType<typeof captureAssembly>

function pack(assembly: Assembly, units: readonly ContextHistoryUnit[]) {
  const instructions: ModelTextPart[] = []
  const messages: ModelMessage[] = []
  const tools: ModelInput['tools'][number][] = []
  const provenance: ContextProvenance[] = []
  for (const contribution of assembly.instructions) {
    for (const part of contribution.content) {
      provenance.push({
        target: 'instruction',
        index: instructions.length,
        sources: [contribution.source],
      })
      instructions.push(part)
    }
  }
  // 外部事实置于历史之前，以单独的 user 数据消息保留来源，不变更历史顺序。
  for (const { source, content } of assembly.data) {
    provenance.push({
      target: 'message',
      index: messages.length,
      sources: [source],
    })
    const label =
      source.type === 'resource'
        ? {
            type: source.type,
            resource: source.resource,
            revision: source.revision,
          }
        : {
            type: source.type,
            contributorId: source.contributorId,
            revision: source.revision,
          }
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: `[上下文数据来源] ${JSON.stringify(label)}` },
        ...content,
      ],
    })
  }
  for (const { sources, messages: original } of units) {
    for (const message of original) {
      provenance.push({ target: 'message', index: messages.length, sources })
      messages.push(message)
    }
  }
  for (const { source, definition } of assembly.tools) {
    provenance.push({ target: 'tool', index: tools.length, sources: [source] })
    tools.push(definition)
  }
  const request = freezeData<ModelRequestSnapshot>({
    call: assembly.call,
    configuration: assembly.configuration,
    input: { instructions, messages, tools, toolChoice: assembly.toolChoice },
  })
  return { request, provenance: freezeData(provenance) }
}

type Packed = ReturnType<typeof pack>

function parseEstimate(raw: unknown): ContextTokenEstimate {
  const estimate = modelFields(captureJson(raw), [
    'estimatorId',
    'estimatorRevision',
    'estimatedTokens',
    'upperBoundTokens',
  ])
  modelString(estimate.estimatorId)
  modelString(estimate.estimatorRevision)
  const estimated =
    estimate.estimatedTokens === null
      ? null
      : modelCount(estimate.estimatedTokens)
  const upper =
    estimate.upperBoundTokens === null
      ? null
      : modelCount(estimate.upperBoundTokens)
  if (upper !== null && estimated !== null && upper < estimated)
    throw new Error('上下文估算上界无效')
  return estimate as ContextTokenEstimate
}

function supportsModel({ input, configuration }: ModelRequestSnapshot) {
  const { toolCalls, reasoning } = configuration.capabilities
  if (!toolCalls && input.tools.length > 0) return false
  return input.messages.every(
    (message) =>
      (message.role !== 'tool' || toolCalls) &&
      (message.role !== 'assistant' ||
        message.content.every(
          (part) =>
            (part.type !== 'tool-call' || toolCalls) &&
            (part.type !== 'reasoning' || reasoning),
        )),
  )
}

function jsonBytes(input: unknown) {
  return Buffer.byteLength(JSON.stringify(input), 'utf8')
}

function fits(
  assembly: Assembly,
  packed: Packed,
  measurement: ContextMeasurement,
  target: number,
  summaries = 0,
) {
  const { limits } = assembly
  return (
    packed.request.input.messages.length + summaries <= limits.maxMessages &&
    measurement.inputBytes + summaries <= limits.maxInputBytes &&
    measurement.metadataBytes + summaries <= limits.maxMetadataBytes &&
    measurement.tokens.upperBoundTokens !== null &&
    measurement.tokens.upperBoundTokens + summaries <= target
  )
}

type Measure = (packed: Packed) => Promise<ContextMeasurement | null>

/** 先找可单次释放容量的区间；多段历史需要逐步压缩时，再核对不可压缩底线。 */
async function chooseRegion(
  assembly: Assembly,
  history: ContextHistorySnapshot,
  full: Packed,
  measurement: ContextMeasurement,
  target: number,
  measure: Measure,
) {
  let useful: readonly ContextHistoryUnit[] | undefined
  const regions = [...compactableRegions(history.units)]
  for (const [start, end] of regions) {
    const remaining = pack(assembly, [
      ...history.units.slice(0, start),
      ...history.units.slice(end),
    ])
    const floor = await measure(remaining)
    if (
      floor === null ||
      floor.tokens.upperBoundTokens === null ||
      floor.tokens.estimatorId !== measurement.tokens.estimatorId ||
      floor.tokens.estimatorRevision !== measurement.tokens.estimatorRevision
    )
      continue
    const count = remaining.request.input.messages.length
    const need = assembly.limits
    const improves =
      (full.request.input.messages.length > need.maxMessages &&
        count + 1 < full.request.input.messages.length) ||
      (measurement.inputBytes > need.maxInputBytes &&
        floor.inputBytes < measurement.inputBytes) ||
      (measurement.metadataBytes > need.maxMetadataBytes &&
        floor.metadataBytes < measurement.metadataBytes) ||
      (measurement.tokens.upperBoundTokens !== null &&
        measurement.tokens.upperBoundTokens > target &&
        floor.tokens.upperBoundTokens < measurement.tokens.upperBoundTokens)
    if (!improves) continue
    const units = history.units.slice(start, end)
    if (fits(assembly, remaining, floor, target, 1)) return units
    useful ??= units
  }
  if (!useful) return undefined
  const required = pack(
    assembly,
    history.units.filter((unit) => unit.retention === 'required'),
  )
  const floor = await measure(required)
  // 必保留单元隔开的连续区间，每段至少留下自己的摘要消息。
  return floor &&
    floor.tokens.estimatorId === measurement.tokens.estimatorId &&
    floor.tokens.estimatorRevision === measurement.tokens.estimatorRevision &&
    fits(assembly, required, floor, target, regions.length)
    ? useful
    : undefined
}

export function createContextService(
  dependencies: ContextServiceDependencies,
): ContextService {
  const { estimateTokens, now, scheduleDeadline } = dependencies
  return {
    async assemble(request) {
      const context = readData(request, 'context')
      const deadlineAt = readData(context, 'deadlineAt')
      if (deadlineAt !== null) modelCount(deadlineAt)
      const deadline = new AbortController()
      const signal = AbortSignal.any([
        readData(request, 'signal'),
        readData(context, 'signal'),
        deadline.signal,
      ])
      const check = () => {
        if (deadlineAt !== null && now() >= deadlineAt) deadline.abort()
        if (signal.aborted)
          throw new DOMException('上下文组装已取消', 'AbortError')
      }
      check()
      const dispose =
        deadlineAt === null
          ? undefined
          : scheduleDeadline(deadlineAt, () => deadline.abort())
      try {
        const result = await assemble(
          request,
          context,
          check,
          async ({ request, provenance }, boundary) => {
            check()
            let tokens: ContextTokenEstimate
            try {
              // 即使收到取消信号，也等本次估算的原 Promise 收尾。
              const observed = await estimateTokens(request, signal)
              check()
              tokens = parseEstimate(observed)
            } catch {
              check()
              return null
            }
            check()
            return {
              inputBytes: jsonBytes(request.input),
              metadataBytes: jsonBytes({
                boundary,
                assemblyRevision: CONTEXT_ASSEMBLY_REVISION,
                provenance,
                tokens,
              }),
              tokens,
            }
          },
        )
        check()
        return result
      } finally {
        dispose?.()
      }
    },
  }
}

async function assemble(
  request: ContextAssemblyRequest,
  execution: ContextAssemblyRequest['context'],
  check: () => void,
  measure: (
    packed: Packed,
    boundary: ContextHistorySnapshot['boundary'],
  ) => Promise<ContextMeasurement | null>,
): Promise<ContextAssemblyResult> {
  let assembly: Assembly
  let target: number
  try {
    assembly = captureAssembly(request, execution.principal.profileId)
    const budget = execution.budget.limits
    const reserve = assembly.configuration.settings.maxOutputTokens
    if (
      budget.maxOutputTokens !== null &&
      reserve > modelCount(budget.maxOutputTokens)
    )
      return blocked('capacity')
    const window = assembly.configuration.capabilities.contextWindowTokens
    target = Math.min(
      assembly.limits.maxInputTokens,
      budget.maxInputTokens === null
        ? Infinity
        : modelCount(budget.maxInputTokens),
      window === null ? Infinity : window - reserve,
    )
  } catch {
    return blocked('unsupported')
  }
  let history: ContextHistorySnapshot
  try {
    history = captureHistory(readData(request, 'history'), {
      profileId: execution.principal.profileId,
      threadId: execution.execution.threadId,
      turnId: execution.execution.turnId,
      step: assembly.step,
    })
  } catch {
    return blocked('invalid-history')
  }
  const { boundary } = history
  const full = pack(assembly, history.units)
  if (!supportsModel(full.request)) return blocked('unsupported')
  if (
    target <= 0 ||
    full.request.input.instructions.length >
      assembly.limits.maxInstructionParts ||
    full.request.input.tools.length > assembly.limits.maxTools
  )
    return blocked('capacity')
  const measureBoundary = (packed: Packed) => measure(packed, boundary)
  const measurement = await measureBoundary(full)
  if (!measurement || measurement.tokens.upperBoundTokens === null)
    return blocked('token-count-unknown', measurement)
  if (fits(assembly, full, measurement, target)) {
    return freezeData({
      status: 'ready',
      snapshot: {
        boundary,
        assemblyRevision: CONTEXT_ASSEMBLY_REVISION,
        ...full,
        measurement: {
          ...measurement,
          tokens: {
            ...measurement.tokens,
            upperBoundTokens: measurement.tokens.upperBoundTokens,
          },
        },
      },
    })
  }
  const units = await chooseRegion(
    assembly,
    history,
    full,
    measurement,
    target,
    measureBoundary,
  )
  check()
  const first = units?.[0]
  if (!first || !units) return blocked('capacity', measurement)
  return freezeData({
    status: 'compaction-required',
    plan: {
      boundary,
      unitIds: [first.unitId, ...units.slice(1).map((unit) => unit.unitId)],
      targetInputTokens: target,
    },
    measurement,
  })
}
